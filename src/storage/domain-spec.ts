import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { watchSuggestionSchema, type WatchSuggestionRecord } from '../model/suggestion'
import { watchTaskSchema, type WatchTaskRecord } from '../model/task'
import { watchEventSchema, type WatchEventRecord } from '../model/event'
import { stageWatchNotificationSchema, type StageWatchNotificationRecord } from '../model/notification'
import type { NotificationId, SuggestionId, WatchEventId, WatchTaskId } from '../model/ids'

/**
 * StageWatch sidecar domain (Constraint A — no custom session events).
 *
 * Layout (one `stagewatch` unit on the routed backend, default `json`):
 *   suggestions   table, key = SuggestionId
 *   tasks         table, key = WatchTaskId   (snapshot embedded in the record)
 *   events        table, key = WatchEventId  (dedupeKey uniqueness enforced)
 *   notifications table, key = NotificationId
 *
 * Schema versioning: the domain spec `version` IS the schema version (1).
 * A medium stamped with a different version rejects at open
 * (`version-mismatch`), and each record is validated by a strict zod schema,
 * so unknown/malformed shapes fail loudly instead of being reinterpreted.
 */
export const STAGEWATCH_DOMAIN_NAME = 'stagewatch'
export const STAGEWATCH_SCHEMA_VERSION = 1

export const stagewatchDomainSpec = defineDomain({
  name: STAGEWATCH_DOMAIN_NAME,
  version: STAGEWATCH_SCHEMA_VERSION,
  tables: {
    suggestions: domainTable<SuggestionId, WatchSuggestionRecord>(watchSuggestionSchema),
    tasks: domainTable<WatchTaskId, WatchTaskRecord>(watchTaskSchema),
    events: domainTable<WatchEventId, WatchEventRecord>(watchEventSchema),
    notifications: domainTable<NotificationId, StageWatchNotificationRecord>(
      stageWatchNotificationSchema,
    ),
  },
})

export type StagewatchDomain = typeof stagewatchDomainSpec
export type StagewatchTableName = keyof StagewatchDomain['tables'] & string
