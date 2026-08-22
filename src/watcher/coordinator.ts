import type { WatchSnapshot } from '../model/snapshot.js'
import type { WatchTaskId } from '../model/ids.js'
import type { StageWatchStore } from '../storage/stagewatch-store.js'
import type { Clock } from '../clock.js'
import { isoNow } from '../clock.js'
import type { IdGenerator } from '../model/ids.js'
import { StageWatchConflictError } from '../errors.js'
import type { GitHubWatchProvider } from '../github/provider.js'
import { diff, changeFingerprint } from './diff.js'
import { materializeNotification } from '../notification/projector.js'

/**
 * WatchCheckRunner — one guarded watch check (frozen P2.5).
 *
 *   load durable task → verify exists+enabled+generation → provider.getSnapshot
 *   → diff(previous, current) → persist WatchEvents (dedupe-safe, EVENTS FIRST)
 *   → advance lastSuccessfulSnapshot (SNAPSHOT SECOND) → record lastCheckedAt.
 *
 * Crash safety: events are durable BEFORE the snapshot advances, so a crash
 * mid-sequence only causes a retry (dedupeKey prevents duplicates), never a
 * permanently lost change.
 *
 * Provider failure (any GitHubProviderError): NO events, NO snapshot
 * replacement, previous successful snapshot retained; only lastCheckedAt is
 * recorded (guarded).
 */
export interface WatchCheckDeps {
  store: StageWatchStore
  provider: GitHubWatchProvider
  clock: Clock
  idGen: IdGenerator
  /** True when the captured generation is no longer current (cancel/re-arm). */
  isStale: (taskId: WatchTaskId, generation: number) => boolean
  log?: (message: string, fields: Record<string, string>) => void
}

export class WatchCheckRunnerImpl {
  constructor(private readonly deps: WatchCheckDeps) {}

  async runCheck(taskId: WatchTaskId, generation: number): Promise<void> {
    if (this.deps.isStale(taskId, generation)) return
    const task = this.deps.store.tasks.get(taskId)
    if (task === undefined || !task.enabled) return
    if (this.deps.isStale(taskId, generation)) return

    const previous = task.lastSuccessfulSnapshot
    let current: WatchSnapshot
    try {
      current = await this.deps.provider.getSnapshot(task.target)
    } catch (error) {
      // Provider failure: never a semantic change. Record the attempt only.
      await this.recordCheckedAt(taskId, generation)
      this.deps.log?.('stagewatch: check failed', {
        taskId,
        errorCode: errorName(error),
      })
      return
    }

    if (this.deps.isStale(taskId, generation)) return
    const now = isoNow(this.deps.clock)

    if (previous === null) {
      // Initial baseline: persist the snapshot, produce ZERO events.
      const baselineTask = this.deps.store.tasks.get(taskId)
      if (baselineTask === undefined || !baselineTask.enabled) return
      if (this.deps.isStale(taskId, generation)) return
      await this.deps.store.tasks.update(taskId, {
        lastSuccessfulSnapshot: current,
        lastCheckedAt: now,
      })
      this.deps.log?.('stagewatch: baseline established', { taskId })
      return
    }

    // EVENTS → NOTIFICATIONS → SNAPSHOT (P2.6 commit ordering). Each write
    // re-verifies existence/enabled/generation.
    const changes = diff(previous, current)
    for (const change of changes) {
      if (!this.canCommit(taskId, generation)) return
      const dedupeKey = `${taskId}:${change.type}:${changeFingerprint(change)}`
      // Resolve the ACTUAL durable event identity (retries must not reference
      // a failed candidate's random id).
      let durable = this.deps.store.events.getByDedupeKey(dedupeKey)
      if (durable === undefined) {
        try {
          durable = await this.deps.store.events.append({
            taskId,
            type: change.type,
            dedupeKey,
            previous: change.previous,
            current: change.current,
          })
        } catch (error) {
          if (error instanceof StageWatchConflictError) {
            durable = this.deps.store.events.getByDedupeKey(dedupeKey)
          } else {
            throw error
          }
        }
      }
      if (durable === undefined) {
        throw new Error(`durable watch event could not be resolved for dedupeKey ${dedupeKey}`)
      }
      this.deps.log?.('stagewatch: event persisted', { taskId, eventType: change.type })
      // NOTIFICATION must be durable BEFORE the snapshot advances; a failure
      // here propagates and blocks the snapshot update.
      if (!this.canCommit(taskId, generation)) return
      await materializeNotification(this.deps.store, task, durable, change)
      this.deps.log?.('stagewatch: notification materialized', { taskId, eventId: durable.id })
    }

    // SNAPSHOT SECOND — only after every event AND notification is durable.
    if (!this.canCommit(taskId, generation)) return
    await this.deps.store.tasks.update(taskId, {
      lastSuccessfulSnapshot: current,
      lastCheckedAt: now,
    })
  }

  private async recordCheckedAt(taskId: WatchTaskId, generation: number): Promise<void> {
    if (!this.canCommit(taskId, generation)) return
    const task = this.deps.store.tasks.get(taskId)
    if (task === undefined || !task.enabled) return
    await this.deps.store.tasks.update(taskId, {
      lastCheckedAt: isoNow(this.deps.clock),
    })
  }

  /** Re-verify the durable task is still present, enabled, and current. */
  private canCommit(taskId: WatchTaskId, generation: number): boolean {
    if (this.deps.isStale(taskId, generation)) return false
    const task = this.deps.store.tasks.get(taskId)
    return task !== undefined && task.enabled
  }
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name
  return 'unknown'
}
