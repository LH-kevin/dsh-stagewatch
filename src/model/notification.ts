import { z } from 'zod'
import { isoDateTimeSchema } from './validation-shared.js'
import { notificationId, sessionId, turnId, watchEventId, watchTaskId, type NotificationId, type SessionId, type TurnId, type WatchEventId, type WatchTaskId } from './ids.js'

/**
 * StageWatchNotification (frozen P2.2) — the durable notification record.
 * Surfacing (badge / list / acknowledge) is P2.6; this schema is the
 * persistence contract. No realtime-push fields are added (Constraint B).
 */
export const stageWatchNotificationSchema = z.strictObject({
  id: z.string().min(1),
  taskId: z.string().min(1),
  eventId: z.string().min(1),
  summary: z.string().min(1),
  createdAt: isoDateTimeSchema,
  acknowledgedAt: isoDateTimeSchema.nullable(),
  originatingSessionId: z.string().min(1),
  originatingTurnId: z.string().min(1),
})

export type StageWatchNotificationRecord = z.infer<typeof stageWatchNotificationSchema>

export interface StageWatchNotification {
  id: NotificationId
  taskId: WatchTaskId
  eventId: WatchEventId
  summary: string
  createdAt: string
  acknowledgedAt: string | null
  originatingSessionId: SessionId
  originatingTurnId: TurnId
}

export type StageWatchNotificationInput = Omit<
  StageWatchNotification,
  'id' | 'createdAt' | 'acknowledgedAt'
>

export function toStageWatchNotification(
  record: StageWatchNotificationRecord,
): StageWatchNotification {
  return {
    ...record,
    id: notificationId(record.id),
    taskId: watchTaskId(record.taskId),
    eventId: watchEventId(record.eventId),
    originatingSessionId: sessionId(record.originatingSessionId),
    originatingTurnId: turnId(record.originatingTurnId),
  }
}
