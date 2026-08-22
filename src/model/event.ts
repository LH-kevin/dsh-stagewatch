import { z } from 'zod'
import { isoDateTimeSchema } from './validation-shared.js'
import { watchEventId, watchTaskId, type WatchEventId, type WatchTaskId } from './ids.js'
import { watchSnapshotSchema, type WatchSnapshot } from './snapshot.js'

/**
 * WatchEvent (frozen P2.2) — one meaningful change, recorded once.
 *
 * Stable event identity strategy:
 *   - `id` is a fresh random UUID (unique per event occurrence).
 *   - `dedupeKey` is the stable natural key: `"<taskId>:<type>:<fingerprint>"`
 *     where `<fingerprint>` is derived deterministically from the previous /
 *     current normalized snapshots by the diff engine (P2.5). The repository
 *     enforces uniqueness on dedupeKey, which is what makes
 *     "restart → same transition observed → no duplicate event" hold.
 */
export const WATCH_EVENT_TYPES = [
  'state-change',
  'draft-change',
  'review-change',
  'ci-change',
  'comment',
  'labels-change',
  'assignees-change',
  'linked-pr-change',
] as const

export type WatchEventType = (typeof WATCH_EVENT_TYPES)[number]

export const watchEventSchema = z.strictObject({
  id: z.string().min(1),
  taskId: z.string().min(1),
  type: z.enum(WATCH_EVENT_TYPES),
  dedupeKey: z.string().min(1),
  previous: watchSnapshotSchema.nullable(),
  current: watchSnapshotSchema,
  createdAt: isoDateTimeSchema,
})

export type WatchEventRecord = z.infer<typeof watchEventSchema>

export interface WatchEvent {
  id: WatchEventId
  taskId: WatchTaskId
  type: WatchEventType
  dedupeKey: string
  previous: WatchSnapshot | null
  current: WatchSnapshot
  createdAt: string
}

export type WatchEventInput = Omit<WatchEvent, 'id' | 'createdAt'>

export function toWatchEvent(record: WatchEventRecord): WatchEvent {
  return {
    ...record,
    id: watchEventId(record.id),
    taskId: watchTaskId(record.taskId),
  }
}
