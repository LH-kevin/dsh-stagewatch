import { z } from 'zod'
import {
  MIN_WATCH_INTERVAL_MINUTES,
  isoDateTimeSchema,
} from './validation-shared.js'
import { sessionId, suggestionId, turnId, type SessionId, type SuggestionId, type TurnId } from './ids.js'
import { watchConditionSchema, type WatchCondition } from './condition.js'
import { watchTargetSchema, type WatchTarget } from './target.js'

/**
 * WatchSuggestion (frozen P2.2). A suggestion is ONLY a UI recommendation:
 * persisting one must never create a WatchTask (Constraint C — explicit user
 * consent). The repository enforces this by construction.
 */
export const watchSuggestionSchema = z.strictObject({
  id: z.string().min(1),
  provider: z.literal('github'),
  target: watchTargetSchema,
  reason: z.string().min(1),
  suggestedConditions: z.array(watchConditionSchema),
  suggestedIntervalMinutes: z.number().int().min(MIN_WATCH_INTERVAL_MINUTES),
  originatingSessionId: z.string().min(1),
  originatingTurnId: z.string().min(1),
  createdAt: isoDateTimeSchema,
})

export type WatchSuggestionRecord = z.infer<typeof watchSuggestionSchema>

export interface WatchSuggestion {
  id: SuggestionId
  provider: 'github'
  target: WatchTarget
  reason: string
  suggestedConditions: WatchCondition[]
  suggestedIntervalMinutes: number
  originatingSessionId: SessionId
  originatingTurnId: TurnId
  createdAt: string
}

export type WatchSuggestionInput = Omit<
  WatchSuggestion,
  'id' | 'createdAt'
>

/** Persisted record → domain value (branding cast at the adapter boundary). */
export function toWatchSuggestion(record: WatchSuggestionRecord): WatchSuggestion {
  return {
    ...record,
    id: suggestionId(record.id),
    originatingSessionId: sessionId(record.originatingSessionId),
    originatingTurnId: turnId(record.originatingTurnId),
  }
}
