import { Context } from '@deepseek-ai/cordis'

export * from './model/index.js'
export * from './storage/index.js'
export * from './errors.js'
export * from './clock.js'

/**
 * dsh-stagewatch — host plugin entry.
 *
 * P2.2: the package API surface (models + storage-domain persistence) is
 * exported above; the plugin body still does no wiring. P2.3 adds the
 * StageWatchService (opens the domain through `ctx.storageDomain`, provides
 * `ctx.stagewatch`) and the Typert remotes.
 *
 * Planned contributions (per docs/PHASE1-ARCHITECTURE-REPORT.md):
 *   P2.3  StageWatchService + stagewatch_suggest tool + Typert remotes
 *   P2.4  GitHubWatchProvider (READ-ONLY REST; token via ctx.credentials)
 *   P2.5  WatchScheduler (ctx.interval + persistent tasks + startup re-arm)
 *        + MeaningfulChangeDetector (deterministic snapshot diff)
 *   P2.6  persistent notifications (badge/list/acknowledge via UI polling)
 */
export const name = 'dsh-stagewatch'

export function apply(ctx: Context): void {
  void ctx
  // P2.3+: open the `stagewatch` storage domain and provide `ctx.stagewatch`.
}
