import type { Scheduler, Disposable } from './scheduler-port.js'
import type { WatchTask } from '../model/task.js'
import type { WatchTaskId } from '../model/ids.js'

/**
 * WatchScheduler — per-task timer registry (frozen P2.5).
 *
 * Invariants:
 *   - one enabled WatchTask ⇒ at most one active interval in this instance
 *     (`arm` is idempotent — re-arming cancels the previous timer first).
 *   - `cancel` removes the timer AND invalidates the execution generation, so
 *     an already in-flight check cannot commit (the coordinator re-verifies).
 *   - overlapping ticks are skipped: at most one in-flight check per task.
 *   - `dispose` (plugin teardown) cancels every timer.
 *
 * The scheduler does NOT touch persistence; it only arms/cancels and routes
 * ticks to the coordinator with the current generation.
 */
export interface WatchCheckRunner {
  /** Run one guarded check for a task under a captured generation. */
  runCheck(taskId: WatchTaskId, generation: number): Promise<void>
}

export interface WatchSchedulerOptions {
  /** Sanitized error logger: taskId + error kind only (never credentials/headers). */
  log?: (message: string, fields: Record<string, string>) => void
}

interface ScheduledEntry {
  disposable: Disposable
  generation: number
  inflight: Promise<void> | null
}

export class WatchScheduler {
  private readonly entries = new Map<string, ScheduledEntry>()
  /** Monotonic generation counter: re-armed tasks always get a NEW generation. */
  private counter = 0

  constructor(
    private readonly scheduler: Scheduler,
    private readonly runner: WatchCheckRunner,
    private readonly options: WatchSchedulerOptions = {},
  ) {}

  /** Arm one task. Idempotent: re-arming cancels the previous timer first. */
  arm(task: WatchTask): void {
    this.cancel(task.id)
    const generation = ++this.counter
    const intervalMs = task.intervalMinutes * 60_000
    if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
      this.options.log?.('stagewatch: task has an invalid interval; not armed', {
        taskId: task.id,
      })
      return
    }
    const disposable = this.scheduler.every(intervalMs, () => {
      void this.tick(task.id).catch((error: unknown) => {
        this.reportFailure(task.id, error)
      })
    })
    this.entries.set(task.id, { disposable, generation, inflight: null })
    this.options.log?.('stagewatch: watch armed', { taskId: task.id })
    // Initial baseline policy: a task without a last successful snapshot gets
    // one immediate background check (never awaited by any RPC).
    if (task.lastSuccessfulSnapshot === null) {
      this.enqueueInitialCheck(task.id)
    }
  }

  /** Cancel the timer and invalidate the execution generation. */
  cancel(taskId: WatchTaskId): void {
    const entry = this.entries.get(taskId)
    if (entry === undefined) return
    entry.disposable.dispose()
    entry.generation += 1
    this.entries.delete(taskId)
    this.options.log?.('stagewatch: watch cancelled', { taskId })
  }

  /** Current generation for a task; -1 when not armed (any capture is stale). */
  generation(taskId: WatchTaskId): number {
    return this.entries.get(taskId)?.generation ?? -1
  }

  isArmed(taskId: WatchTaskId): boolean {
    return this.entries.has(taskId)
  }

  get armedCount(): number {
    return this.entries.size
  }

  /** Cancel every timer (plugin teardown). */
  dispose(): void {
    for (const entry of this.entries.values()) {
      entry.disposable.dispose()
    }
    this.entries.clear()
  }

  /** Fire-and-forget initial baseline check; never awaited by callers. */
  private enqueueInitialCheck(taskId: WatchTaskId): void {
    void this.tick(taskId).catch((error: unknown) => {
      this.reportFailure(taskId, error)
    })
  }

  /** Run one check now (respecting in-flight/generation guards); returns when it settles. */
  checkNow(taskId: WatchTaskId): Promise<void> {
    return this.tick(taskId).catch((error: unknown) => {
      this.reportFailure(taskId, error)
    })
  }

  /** Test seam: await every currently in-flight check (initial checks included). */
  async flushPendingChecks(): Promise<void> {
    const inflight = [...this.entries.values()]
      .map((entry) => entry.inflight)
      .filter((promise): promise is Promise<void> => promise !== null)
    await Promise.all(inflight)
  }

  private async tick(taskId: WatchTaskId): Promise<void> {
    const entry = this.entries.get(taskId)
    if (entry === undefined) return
    // Overlap protection: at most one in-flight check per task.
    if (entry.inflight !== null) return
    const generation = entry.generation
    const run = this.runner
      .runCheck(taskId, generation)
      .catch((error: unknown) => {
        this.reportFailure(taskId, error)
      })
      .finally(() => {
        const current = this.entries.get(taskId)
        if (current !== undefined && current.inflight === run) {
          current.inflight = null
        }
      })
    entry.inflight = run
    await run
  }

  private reportFailure(taskId: WatchTaskId, error: unknown): void {
    const code =
      error instanceof Error
        ? error.name
        : typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : 'UNKNOWN'
    this.options.log?.('stagewatch: check failed', { taskId, errorCode: code })
  }
}
