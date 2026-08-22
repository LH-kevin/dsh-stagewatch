import { createHash } from 'node:crypto'
import type { StageWatchStore } from '../storage/stagewatch-store.js'
import type { WatchTask } from '../model/task.js'
import type { WatchEvent } from '../model/event.js'
import type { StageWatchNotification, StageWatchNotificationInput } from '../model/notification.js'
import type { NotificationId } from '../model/ids.js'
import type { SemanticChange } from '../watcher/diff.js'
import { diff, changeFingerprint } from '../watcher/diff.js'
import { formatNotification, NotificationProjectionError } from './formatter.js'

/**
 * NotificationProjector (frozen P2.6).
 *
 *   WatchEvent = semantic source of truth
 *   StageWatchNotification = user-facing durable projection
 *
 * Invariants:
 *   - one durable WatchEvent ⇒ at most one Notification.
 *   - deterministic identity: `notification:<sha256(eventId)>` — retries and
 *     concurrent materializations converge on the same logical record
 *     (createOrGet with the deterministic id).
 *   - the projector NEVER calls GitHub, NEVER re-diffs independently, and
 *     only references ACTUAL durable event ids.
 */

export function notificationIdForEvent(eventId: string): NotificationId {
  return `notification:${createHash('sha256').update(eventId).digest('hex')}` as NotificationId
}

export async function materializeNotification(
  store: StageWatchStore,
  task: WatchTask,
  event: WatchEvent,
  change: SemanticChange,
): Promise<StageWatchNotification> {
  const input: StageWatchNotificationInput = {
    taskId: task.id,
    eventId: event.id,
    summary: formatNotification(task, event, change),
    originatingSessionId: task.originatingSessionId,
    originatingTurnId: task.originatingTurnId,
  }
  return store.notifications.createOrGet(notificationIdForEvent(event.id), input)
}

/**
 * Reconstruct the exact semantic change behind a durable event by re-running
 * the frozen detector over its previous/current snapshots and matching type +
 * fingerprint. Returns undefined when the event cannot be reconstructed —
 * callers must NOT guess.
 */
export function reconstructChange(event: WatchEvent): SemanticChange | undefined {
  const candidates = diff(event.previous, event.current)
  return candidates.find(
    (candidate) =>
      candidate.type === event.type &&
      `${event.taskId}:${candidate.type}:${changeFingerprint(candidate)}` === event.dedupeKey,
  )
}

export interface ReconciliationResult {
  materialized: number
  skipped: number
}

/**
 * Startup reconciliation: durable WatchEvents without a Notification get one.
 * Scope (frozen): disabled tasks' historical events still materialize (the
 * event is a confirmed durable semantic fact); deleted-task orphan events are
 * skipped with a sanitized diagnostic (no resurrection, no fabricated origin);
 * already-durable notifications are never touched.
 */
export async function reconcileNotifications(
  store: StageWatchStore,
  log?: (message: string, fields: Record<string, string>) => void,
): Promise<ReconciliationResult> {
  let materialized = 0
  let skipped = 0
  for (const task of store.tasks.list()) {
    for (const event of store.events.listByTask(task.id)) {
      if (store.notifications.findByEventId(event.id) !== undefined) continue
      const change = reconstructChange(event)
      if (change === undefined) {
        skipped += 1
        log?.('stagewatch: reconciliation skipped unreconstructable event', {
          taskId: task.id,
          eventId: event.id,
        })
        continue
      }
      try {
        await materializeNotification(store, task, event, change)
        materialized += 1
      } catch (error) {
        if (error instanceof NotificationProjectionError) {
          skipped += 1
          log?.('stagewatch: reconciliation skipped unformattable event', {
            taskId: task.id,
            eventId: event.id,
          })
          continue
        }
        throw error
      }
    }
  }
  return { materialized, skipped }
}
