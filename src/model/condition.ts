import { z } from 'zod'

/**
 * MVP condition universe (frozen P2.2): the watch reason / condition
 * categories the agent may attach to a suggestion. Semantic GitHub matching
 * (transition conditions) is P2.5 and extends this union then, with a schema
 * version bump per the persistence contract.
 */
export const WATCH_STATE_LABELS = [
  'waiting_for_review',
  'waiting_for_ci',
  'waiting_for_merge',
  'waiting_for_maintainer',
  'competing_pr',
  'blocked_by_external_change',
  'waiting_for_issue_update',
] as const

export type WatchStateLabel = (typeof WATCH_STATE_LABELS)[number]

export const watchConditionSchema = z.strictObject({
  category: z.enum(WATCH_STATE_LABELS),
})

export type WatchCondition = z.infer<typeof watchConditionSchema>
