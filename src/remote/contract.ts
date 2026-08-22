import { z } from 'zod'
import { watchTargetSchema, type WatchTarget } from '../model/target.js'
import { watchConditionSchema, type WatchCondition } from '../model/condition.js'
import { watchSnapshotSchema, type WatchSnapshot } from '../model/snapshot.js'

/**
 * StageWatch Remote wire contract (frozen P2.3). Requests and views are
 * plain JSON-safe shapes; branded domain types never cross the wire.
 */

// ── requests ────────────────────────────────────────────────────────────────

export const createWatchTaskRequestSchema = z.strictObject({
  /** Authorization anchor: the ONLY client-supplied identity for creation. */
  suggestionId: z.string().min(1),
})
export type CreateWatchTaskRequest = z.infer<typeof createWatchTaskRequestSchema>

export const watchTaskIdRequestSchema = z.strictObject({
  taskId: z.string().min(1),
})
export type WatchTaskIdRequest = z.infer<typeof watchTaskIdRequestSchema>

export const listWatchSuggestionsRequestSchema = z.strictObject({
  sessionId: z.string().min(1),
  /** Turn number as decimal string; derived client-side from the log, never user input. */
  turn: z.string().regex(/^\d+$/, 'turn must be a decimal string'),
})
export type ListWatchSuggestionsRequest = z.infer<typeof listWatchSuggestionsRequestSchema>

export const listWatchTasksRequestSchema = z.strictObject({
  sessionId: z.string().min(1).optional(),
})
export type ListWatchTasksRequest = z.infer<typeof listWatchTasksRequestSchema>

export const listNotificationsRequestSchema = z.strictObject({
  /** Newest-first page size (1..100; default 50). */
  limit: z.number().int().min(1).max(100).optional(),
})
export type ListNotificationsRequest = z.infer<typeof listNotificationsRequestSchema>

export const notificationIdRequestSchema = z.strictObject({
  /** The ONLY client-submitted field for acknowledge; nothing else is accepted. */
  notificationId: z.string().min(1),
})
export type NotificationIdRequest = z.infer<typeof notificationIdRequestSchema>

export const getUnreadNotificationCountRequestSchema = z.strictObject({})
export type GetUnreadNotificationCountRequest = z.infer<
  typeof getUnreadNotificationCountRequestSchema
>

// ── views ───────────────────────────────────────────────────────────────────

/** Wire projection of a WatchSuggestion (ids are plain strings on the wire). */
export const watchSuggestionViewSchema = z.strictObject({
  id: z.string().min(1),
  provider: z.literal('github'),
  target: watchTargetSchema,
  reason: z.string().min(1),
  suggestedConditions: z.array(watchConditionSchema),
  suggestedIntervalMinutes: z.number().int().min(1),
  originatingSessionId: z.string().min(1),
  originatingTurnId: z.string().min(1),
  createdAt: z.string().min(1),
})
export type WatchSuggestionView = z.infer<typeof watchSuggestionViewSchema>

/** Wire projection of a WatchTask. */
export const watchTaskViewSchema = z.strictObject({
  id: z.string().min(1),
  suggestionId: z.string().min(1),
  provider: z.literal('github'),
  target: watchTargetSchema,
  conditions: z.array(watchConditionSchema),
  intervalMinutes: z.number().int().min(1),
  enabled: z.boolean(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  lastCheckedAt: z.string().nullable(),
  lastSuccessfulSnapshot: watchSnapshotSchema.nullable(),
  originatingSessionId: z.string().min(1),
  originatingTurnId: z.string().min(1),
})
export type WatchTaskView = z.infer<typeof watchTaskViewSchema>

/** Wire projection of a StageWatchNotification (ids are plain strings on the wire). */
export const watchNotificationViewSchema = z.strictObject({
  id: z.string().min(1),
  taskId: z.string().min(1),
  eventId: z.string().min(1),
  summary: z.string().min(1),
  createdAt: z.string().min(1),
  acknowledgedAt: z.string().nullable(),
  originatingSessionId: z.string().min(1),
  originatingTurnId: z.string().min(1),
})
export type WatchNotificationView = z.infer<typeof watchNotificationViewSchema>

// ── RPC results ─────────────────────────────────────────────────────────────

/**
 * StageWatch RPC business-error codes. Infrastructure failures (storage
 * errors) are NOT leaked raw: they map to `storage-failure` with a safe
 * message.
 */
export const STAGEWATCH_RPC_CODES = [
  'invalid-request',
  'suggestion-not-found',
  'task-not-found',
  'task-conflict',
  'notification-not-found',
  'storage-failure',
] as const
export type StagewatchRpcCode = (typeof STAGEWATCH_RPC_CODES)[number]

export type RpcOk<T> = { readonly ok: true; readonly value: T }
export type RpcErr = { readonly ok: false; readonly error: { readonly code: StagewatchRpcCode; readonly message: string } }
export type RpcResult<T> = RpcOk<T> | RpcErr

export function rpcOk<T>(value: T): RpcOk<T> {
  return { ok: true, value }
}
export function rpcErr(code: StagewatchRpcCode, message: string): RpcErr {
  return { ok: false, error: { code, message } }
}

/** Validate one untrusted RPC request at the server boundary. */
export function parseRpcRequest<T>(schema: z.ZodType<T>, request: unknown): T {
  const result = schema.safeParse(request)
  if (!result.success) {
    throw rpcErr('invalid-request', `invalid request: ${result.error.message}`)
  }
  return result.data
}

export function toSuggestionView(suggestion: {
  id: string
  provider: 'github'
  target: WatchTarget
  reason: string
  suggestedConditions: WatchCondition[]
  suggestedIntervalMinutes: number
  originatingSessionId: string
  originatingTurnId: string
  createdAt: string
}): WatchSuggestionView {
  return { ...suggestion }
}

export function toTaskView(task: {
  id: string
  suggestionId: string
  provider: 'github'
  target: WatchTarget
  conditions: WatchCondition[]
  intervalMinutes: number
  enabled: boolean
  createdAt: string
  updatedAt: string
  lastCheckedAt: string | null
  lastSuccessfulSnapshot: WatchSnapshot | null
  originatingSessionId: string
  originatingTurnId: string
}): WatchTaskView {
  return { ...task }
}

export function toNotificationView(notification: {
  id: string
  taskId: string
  eventId: string
  summary: string
  createdAt: string
  acknowledgedAt: string | null
  originatingSessionId: string
  originatingTurnId: string
}): WatchNotificationView {
  return { ...notification }
}

// ── RPC result wire schemas (shared by the host codecs and client codecs) ───

export function rpcResultSchema<T extends z.ZodType>(valueSchema: T) {
  return z.union([
    z.strictObject({ ok: z.literal(true), value: valueSchema }),
    z.strictObject({
      ok: z.literal(false),
      error: z.strictObject({
        code: z.enum(STAGEWATCH_RPC_CODES),
        message: z.string(),
      }),
    }),
  ])
}

export const listWatchSuggestionsResultSchema = rpcResultSchema(z.array(watchSuggestionViewSchema))
export const watchTaskResultSchema = rpcResultSchema(watchTaskViewSchema)
export const watchTaskListResultSchema = rpcResultSchema(z.array(watchTaskViewSchema))
export const deleteWatchTaskResultSchema = rpcResultSchema(z.strictObject({ deleted: z.boolean() }))
export const notificationListResultSchema = rpcResultSchema(z.array(watchNotificationViewSchema))
export const notificationResultSchema = rpcResultSchema(watchNotificationViewSchema)
export const unreadNotificationCountResultSchema = rpcResultSchema(
  z.strictObject({ count: z.number().int().min(0) }),
)

export type ListWatchSuggestionsResult = z.infer<typeof listWatchSuggestionsResultSchema>
export type WatchTaskResult = z.infer<typeof watchTaskResultSchema>
export type WatchTaskListResult = z.infer<typeof watchTaskListResultSchema>
export type DeleteWatchTaskResult = z.infer<typeof deleteWatchTaskResultSchema>
export type NotificationListResult = z.infer<typeof notificationListResultSchema>
export type NotificationResult = z.infer<typeof notificationResultSchema>
export type UnreadNotificationCountResult = z.infer<typeof unreadNotificationCountResultSchema>
