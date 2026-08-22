/** Minimal clock abstraction for deterministic tests (no date library). */
export type Clock = () => Date

export const systemClock: Clock = () => new Date()

/** Format a clock read as the canonical ISO-8601 UTC string used everywhere. */
export function isoNow(clock: Clock): string {
  return clock().toISOString()
}
