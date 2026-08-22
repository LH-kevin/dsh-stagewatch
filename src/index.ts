import { Context } from '@deepseek-ai/cordis'

/**
 * dsh-stagewatch — host plugin entry.
 *
 * P2.1 skeleton: this entry exists so the Cordis Loader mounts the plugin and
 * the `dsh.client` browser half is served into `window.__DSH_BOOT__`. No
 * business logic yet.
 *
 * Planned contributions (per docs/PHASE1-ARCHITECTURE-REPORT.md, verdict
 * READY_FOR_MVP):
 *   P2.2  StageWatchService + WatchTaskRepository + NotificationRepository
 *        (storage-domain sidecar; Constraint A — no custom session events)
 *   P2.3  stagewatch_suggest tool (dsh-schedule registration pattern) +
 *        Typert remotes (create/list/get/enable/disable/delete/notifications)
 *   P2.4  GitHubWatchProvider (READ-ONLY REST; token via ctx.credentials)
 *   P2.5  WatchScheduler (ctx.interval + persistent tasks + startup re-arm)
 *        + MeaningfulChangeDetector (deterministic snapshot diff)
 *   P2.6  persistent notifications (badge/list/acknowledge via UI polling;
 *        Constraint B — no custom host→client events)
 */
export const name = 'dsh-stagewatch'

export function apply(ctx: Context): void {
  void ctx
  // P2.2+: open the `stagewatch` storage domain and provide `ctx.stagewatch`.
}
