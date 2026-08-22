import type { WatchSuggestion } from '../model/suggestion.js'
import type { WatchTaskInput } from '../model/task.js'

/**
 * Derive the server-authoritative WatchTaskInput from a persisted suggestion.
 * The client never supplies any of these fields (P2.3 trust boundary); the
 * task id, timestamps, and enabled flag are assigned by the repository.
 */
export function taskInputFromSuggestion(suggestion: WatchSuggestion): WatchTaskInput {
  return {
    suggestionId: suggestion.id,
    provider: suggestion.provider,
    target: suggestion.target,
    conditions: suggestion.suggestedConditions,
    intervalMinutes: suggestion.suggestedIntervalMinutes,
    originatingSessionId: suggestion.originatingSessionId,
    originatingTurnId: suggestion.originatingTurnId,
  }
}
