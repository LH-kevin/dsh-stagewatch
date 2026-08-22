import { z } from 'zod'
import {
  MIN_WATCH_INTERVAL_MINUTES,
  isoDateTimeSchema,
} from './validation-shared.js'
import { sessionId, suggestionId, turnId, watchTaskId, type SessionId, type SuggestionId, type TurnId, type WatchTaskId } from './ids.js'
import { watchConditionSchema, type WatchCondition } from './condition.js'
import { watchTargetSchema, type WatchTarget } from './target.js'
import { watchSnapshotSchema, type WatchSnapshot } from './snapshot.js'

/**
 * WatchTask (frozen P2.2). Created only through explicit user consent (RPC),
 * never by persisting a suggestion. Invariants:
 *   - intervalMinutes >= 15
 *   - one task per suggestionId (enforced by the repository)
 *   - enabled / lastCheckedAt / lastSuccessfulSnapshot are durable
 *   - no credential field exists (enforced by the strict schema)
 */
export const watchTaskSchema = z.strictObject({
  id: z.string().min(1),
  suggestionId: z.string().min(1),
  provider: z.literal('github'),
  target: watchTargetSchema,
  conditions: z.array(watchConditionSchema),
  intervalMinutes: z.number().int().min(MIN_WATCH_INTERVAL_MINUTES),
  enabled: z.boolean(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  lastCheckedAt: isoDateTimeSchema.nullable(),
  lastSuccessfulSnapshot: watchSnapshotSchema.nullable(),
  originatingSessionId: z.string().min(1),
  originatingTurnId: z.string().min(1),
})

export type WatchTaskRecord = z.infer<typeof watchTaskSchema>

export interface WatchTask {
  id: WatchTaskId
  suggestionId: SuggestionId
  provider: 'github'
  target: WatchTarget
  conditions: WatchCondition[]
  intervalMinutes: number
  enabled: boolean
  createdAt: string
  updatedAt: string
  lastCheckedAt: string | null
  lastSuccessfulSnapshot: WatchSnapshot | null
  originatingSessionId: SessionId
  originatingTurnId: TurnId
}

export type WatchTaskInput = Omit<
  WatchTask,
  'id' | 'createdAt' | 'updatedAt' | 'enabled' | 'lastCheckedAt' | 'lastSuccessfulSnapshot'
>

/** Mutable fields (id / createdAt / suggestionId / provider / originating* are immutable). */
export type WatchTaskPatch = Partial<
  Pick<
    WatchTask,
    'target' | 'conditions' | 'intervalMinutes' | 'enabled' | 'lastCheckedAt' | 'lastSuccessfulSnapshot'
  >
>

export function toWatchTask(record: WatchTaskRecord): WatchTask {
  return {
    ...record,
    id: watchTaskId(record.id),
    suggestionId: suggestionId(record.suggestionId),
    originatingSessionId: sessionId(record.originatingSessionId),
    originatingTurnId: turnId(record.originatingTurnId),
  }
}
