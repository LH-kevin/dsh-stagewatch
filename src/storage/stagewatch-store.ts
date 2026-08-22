import type { Domain, DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { systemClock, type Clock } from '../clock'
import { defaultIdGenerator, type IdGenerator } from '../model/ids'
import { stagewatchDomainSpec, type StagewatchDomain } from './domain-spec'
import { mapStorageError } from './map-error'
import { SuggestionRepository } from './suggestion-repository'
import { WatchTaskRepository } from './task-repository'
import { WatchEventRepository } from './event-repository'
import { NotificationRepository } from './notification-repository'
import type { StagewatchTables } from './shared'

export interface StageWatchStoreOptions {
  clock?: Clock
  idGen?: IdGenerator
}

export interface StageWatchStore {
  readonly tables: StagewatchTables
  readonly suggestions: SuggestionRepository
  readonly tasks: WatchTaskRepository
  readonly events: WatchEventRepository
  readonly notifications: NotificationRepository
  /** Idempotent; closes the opened domain (disposing the context also closes it). */
  close(): Promise<void>
}

/**
 * Open the StageWatch sidecar domain on a harness DomainFacility and bind the
 * repository layer. Storage failures (malformed medium, version mismatch,
 * invalid records) surface as StageWatchSchemaVersionError /
 * StageWatchStorageError.
 */
export async function openStageWatchStore(
  facility: DomainFacility,
  options: StageWatchStoreOptions = {},
): Promise<StageWatchStore> {
  const clock = options.clock ?? systemClock
  const idGen = options.idGen ?? defaultIdGenerator
  let domain: Domain<StagewatchDomain>
  try {
    domain = await facility.open(stagewatchDomainSpec)
  } catch (error) {
    mapStorageError(error)
  }
  const deps = { clock, idGen }
  let closed = false
  return {
    tables: {
      suggestions: domain.table('suggestions'),
      tasks: domain.table('tasks'),
      events: domain.table('events'),
      notifications: domain.table('notifications'),
    },
    suggestions: new SuggestionRepository(domain.table('suggestions'), deps),
    tasks: new WatchTaskRepository(domain.table('tasks'), deps),
    events: new WatchEventRepository(domain.table('events'), deps),
    notifications: new NotificationRepository(domain.table('notifications'), deps),
    async close() {
      if (closed) return
      closed = true
      await domain.close()
    },
  }
}
