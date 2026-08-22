import { z } from 'zod'

/** Floor for every watch interval. Below this a task is refused (rate-limit safety). */
export const MIN_WATCH_INTERVAL_MINUTES = 15

/** Default interval applied by task creation when the suggestion omits one. */
export const DEFAULT_WATCH_INTERVAL_MINUTES = 60

/**
 * Canonical timestamp representation: ISO-8601 UTC with milliseconds,
 * exactly what `Date.prototype.toISOString()` emits.
 */
export const isoDateTimeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'expected ISO-8601 UTC timestamp (YYYY-MM-DDTHH:mm:ss.sssZ)')
