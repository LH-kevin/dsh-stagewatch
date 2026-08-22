import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { parseWith, StageWatchConflictError } from '../errors.js'
import { isoNow } from '../clock.js'
import { suggestionId, type SuggestionId } from '../model/ids.js'
import {
  toWatchSuggestion,
  watchSuggestionSchema,
  type WatchSuggestion,
  type WatchSuggestionInput,
  type WatchSuggestionRecord,
} from '../model/suggestion.js'
import type { RepositoryDeps } from './map-error.js'
import { byCreatedAtAsc } from './shared.js'

/**
 * SuggestionRepository — persists WatchSuggestion records only.
 * Persisting a suggestion has NO task side effect (Constraint C): this
 * repository touches exclusively the `suggestions` table.
 */
export class SuggestionRepository {
  constructor(
    private readonly table: KvTable<SuggestionId, WatchSuggestionRecord>,
    private readonly deps: RepositoryDeps,
  ) {}

  async create(input: WatchSuggestionInput): Promise<WatchSuggestion> {
    const suggestion: WatchSuggestion = {
      id: suggestionId(this.deps.idGen()),
      ...input,
      createdAt: isoNow(this.deps.clock),
    }
    const record: WatchSuggestionRecord = { ...suggestion }
    parseWith(watchSuggestionSchema, record, 'watch suggestion')
    if (this.table.get(suggestion.id) !== undefined) {
      throw new StageWatchConflictError(`suggestion id already exists: ${suggestion.id}`)
    }
    await this.table.put(suggestion.id, record)
    return suggestion
  }

  get(id: SuggestionId): WatchSuggestion | undefined {
    const record = this.table.get(id)
    return record === undefined ? undefined : toWatchSuggestion(record)
  }

  list(): WatchSuggestion[] {
    return [...this.table.entries()]
      .map(([, record]) => toWatchSuggestion(record))
      .sort(byCreatedAtAsc)
  }

  /** Returns false when the id was already absent; no task is touched. */
  async delete(id: SuggestionId): Promise<boolean> {
    return this.table.delete(id)
  }
}
