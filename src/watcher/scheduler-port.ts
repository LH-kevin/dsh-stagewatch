import type { Context } from '@deepseek-ai/cordis'
// Loads the timer Context augmentation (`ctx.interval`).
import type {} from '@deepseek-ai/cordis-plugin-timer'

/**
 * Minimal scheduler port (frozen P2.5) — a thin `every` abstraction so
 * deterministic tests never depend on real timers.
 *
 * Production adapter: Cordis `ctx.interval(callback, delay)` — returns a
 * fiber-bound disposer; a throwing callback is NOT contained by the timer, so
 * callers MUST guard every callback (the watch scheduler does).
 */
export interface Disposable {
  dispose(): void
}

export interface Scheduler {
  every(intervalMs: number, callback: () => void | Promise<void>): Disposable
}

/** Production adapter over the real Harness `ctx.interval`. */
export function cordisIntervalScheduler(ctx: Context): Scheduler {
  return {
    every(intervalMs, callback) {
      const dispose = ctx.interval(() => {
        void callback()
      }, intervalMs)
      return { dispose }
    },
  }
}

/**
 * Deterministic fake scheduler for tests: no real timers; ticks are fired
 * manually. `every` registers the callback; `fireOnce` / `fireAll` invoke
 * registered callbacks.
 */
export class FakeScheduler implements Scheduler {
  private readonly callbacks = new Map<number, () => void | Promise<void>>()
  private nextId = 1
  readonly intervals = new Map<number, number>()

  every(intervalMs: number, callback: () => void | Promise<void>): Disposable {
    const id = this.nextId++
    this.callbacks.set(id, callback)
    this.intervals.set(id, intervalMs)
    return {
      dispose: () => {
        this.callbacks.delete(id)
        this.intervals.delete(id)
      },
    }
  }

  get size(): number {
    return this.callbacks.size
  }

  /** Fire the FIRST registered callback (deterministic). */
  async fireOnce(): Promise<void> {
    const first = this.callbacks.values().next().value
    if (first !== undefined) await first()
  }

  /** Fire every registered callback in registration order. */
  async fireAll(): Promise<void> {
    for (const callback of [...this.callbacks.values()]) {
      await callback()
    }
  }

  dispose(): void {
    this.callbacks.clear()
    this.intervals.clear()
  }
}
