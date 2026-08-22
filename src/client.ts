/**
 * dsh-stagewatch — browser half.
 *
 * P2.1 skeleton: the client bundle registers via the module loader so the web
 * shell kernel adopts it as a plugin entry. No UI contributions yet.
 *
 * Planned contributions (per docs/PHASE1-ARCHITECTURE-REPORT.md):
 *   P2.3  `conversation.chat.assistant-actions` entry rendering the
 *        [监控 owner/repo PR #N] button for an unconsumed WatchSuggestion,
 *        backed by `ctx.remote.stagewatch.*` (self-mounted via
 *        `ctx.remote.$mount`, no api-remotes changes).
 *   P2.6  badge / unread count / notification list, refreshed by UI polling
 *        (Constraint B — no custom host→client events).
 */

// Required client services; filled in as each feature lands (P2.3+).
export const inject = [] as const

export function apply(_ctx: unknown): void {
  // P2.3+: register the assistant-actions slot entry and mount the remote.
}
