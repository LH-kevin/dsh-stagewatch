import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { parseWith, StageWatchConflictError } from '../errors.js'
import { isoNow } from '../clock.js'
import { watchEventId, type WatchEventId, type WatchTaskId } from '../model/ids.js'
import {
  toWatchEvent,
  watchEventSchema,
  type WatchEvent,
  type WatchEventInput,
  type WatchEventRecord,
} from '../model/event.js'
import type { RepositoryDeps } from './map-error.js'
import { byCreatedAtAsc } from './shared.js'

/**
 * WatchEventRepository — append-only event log with a stable dedupeKey.
 *
 * One meaningful transition must produce exactly one event, across restarts:
 * `existsByDedupeKey()` is the check the diff engine (P2.5) performs before
 * appending, and `append()` refuses a second event with the same dedupeKey.
 */
export class WatchEventRepository {
  constructor(
    private readonly table: KvTable<WatchEventId, WatchEventRecord>,
    private readonly deps: RepositoryDeps,
  ) {}

  async append(input: WatchEventInput): Promise<WatchEvent> {
    const event: WatchEvent = {
      id: watchEventId(this.deps.idGen()),
      ...input,
      createdAt: isoNow(this.deps.clock),
    }
    const record: WatchEventRecord = { ...event }
    parseWith(watchEventSchema, record, 'watch event')
    if (this.table.get(event.id) !== undefined) {
      throw new StageWatchConflictError(`watch event id already exists: ${event.id}`)
    }
    if (this.existsByDedupeKey(input.dedupeKey)) {
      throw new StageWatchConflictError(
        `watch event with dedupeKey already exists: ${input.dedupeKey}`,
      )
    }
    await this.table.put(event.id, record)
    return event
  }

  get(id: WatchEventId): WatchEvent | undefined {
    const record = this.table.get(id)
    return record === undefined ? undefined : toWatchEvent(record)
  }

  listByTask(taskId: WatchTaskId): WatchEvent[] {
    return [...this.table.entries()]
      .filter(([, record]) => record.taskId === taskId)
      .map(([, record]) => toWatchEvent(record))
      .sort(byCreatedAtAsc)
  }

  /** Stable transition identity across restarts (dedupe foundation). */
  existsByDedupeKey(dedupeKey: string): boolean {
    for (const [, record] of this.table.entries()) {
      if (record.dedupeKey === dedupeKey) return true
    }
    return false
  }

  /**
   * Resolve the ACTUAL durable event for a dedupeKey (P2.6). A retry that hit
   * the dedupe guard must reference the existing durable event identity, not a
   * failed candidate's random id.
   */
  getByDedupeKey(dedupeKey: string): WatchEvent | undefined {
    for (const [, record] of this.table.entries()) {
      if (record.dedupeKey === dedupeKey) return toWatchEvent(record)
    }
    return undefined
  }
}
