import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { parseWith, StageWatchConflictError, StageWatchNotFoundError } from '../errors.js'
import { isoNow } from '../clock.js'
import { watchTaskId, type SuggestionId, type WatchTaskId } from '../model/ids.js'
import {
  toWatchTask,
  watchTaskSchema,
  type WatchTask,
  type WatchTaskInput,
  type WatchTaskPatch,
  type WatchTaskRecord,
} from '../model/task.js'
import type { RepositoryDeps } from './map-error.js'
import { byCreatedAtAsc } from './shared.js'

/**
 * WatchTaskRepository — durable task CRUD.
 *
 * Idempotency foundation (P2.3 relies on it): at most ONE task per
 * suggestionId, enforced here in the persistence contract — a duplicate
 * create is refused with StageWatchConflictError, never left to the UI.
 * Task ids are unique; an existing id is never silently overwritten.
 */
export class WatchTaskRepository {
  constructor(
    private readonly table: KvTable<WatchTaskId, WatchTaskRecord>,
    private readonly deps: RepositoryDeps,
  ) {}

  async create(input: WatchTaskInput): Promise<WatchTask> {
    const task: WatchTask = {
      id: watchTaskId(this.deps.idGen()),
      ...input,
      enabled: true,
      createdAt: isoNow(this.deps.clock),
      updatedAt: isoNow(this.deps.clock),
      lastCheckedAt: null,
      lastSuccessfulSnapshot: null,
    }
    const record: WatchTaskRecord = { ...task }
    parseWith(watchTaskSchema, record, 'watch task')
    if (this.table.get(task.id) !== undefined) {
      throw new StageWatchConflictError(`watch task id already exists: ${task.id}`)
    }
    if (this.findBySuggestionId(input.suggestionId) !== undefined) {
      throw new StageWatchConflictError(
        `a watch task for suggestion ${input.suggestionId} already exists`,
      )
    }
    await this.table.put(task.id, record)
    return task
  }

  get(id: WatchTaskId): WatchTask | undefined {
    const record = this.table.get(id)
    return record === undefined ? undefined : toWatchTask(record)
  }

  list(): WatchTask[] {
    return [...this.table.entries()]
      .map(([, record]) => toWatchTask(record))
      .sort(byCreatedAtAsc)
  }

  /** Enabled tasks only — the scheduler restoration boundary (P2.5 consumes this). */
  listEnabled(): WatchTask[] {
    return this.list().filter((task) => task.enabled)
  }

  findBySuggestionId(suggestionId: SuggestionId): WatchTask | undefined {
    for (const [, record] of this.table.entries()) {
      if (record.suggestionId === suggestionId) return toWatchTask(record)
    }
    return undefined
  }

  /** Full-record replace; `updatedAt` is always advanced. Immutable fields excluded from patch. */
  async update(id: WatchTaskId, patch: WatchTaskPatch): Promise<WatchTask> {
    const current = this.table.get(id)
    if (current === undefined) {
      throw new StageWatchNotFoundError(`watch task not found: ${id}`)
    }
    const next: WatchTaskRecord = {
      ...current,
      ...patch,
      updatedAt: isoNow(this.deps.clock),
    }
    parseWith(watchTaskSchema, next, 'watch task')
    await this.table.put(id, next)
    return toWatchTask(next)
  }

  async enable(id: WatchTaskId): Promise<WatchTask> {
    return this.update(id, { enabled: true })
  }

  async disable(id: WatchTaskId): Promise<WatchTask> {
    return this.update(id, { enabled: false })
  }

  /** Returns false when the id was already absent; the record stays deleted after reopen. */
  async delete(id: WatchTaskId): Promise<boolean> {
    return this.table.delete(id)
  }
}
