import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { WatchSuggestionRecord } from '../model/suggestion.js'
import type { WatchTaskRecord } from '../model/task.js'
import type { WatchEventRecord } from '../model/event.js'
import type { StageWatchNotificationRecord } from '../model/notification.js'
import type { NotificationId, SuggestionId, WatchEventId, WatchTaskId } from '../model/ids.js'

/** Typed table handles of the opened StageWatch domain. */
export interface StagewatchTables {
  suggestions: KvTable<SuggestionId, WatchSuggestionRecord>
  tasks: KvTable<WatchTaskId, WatchTaskRecord>
  events: KvTable<WatchEventId, WatchEventRecord>
  notifications: KvTable<NotificationId, StageWatchNotificationRecord>
}

/** Stable sort key: createdAt ascending, id as tie-break. */
export function byCreatedAtAsc(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
}
