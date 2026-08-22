import { Context } from '@deepseek-ai/cordis'

export * from './model/index.js'
export * from './storage/index.js'
export * from './errors.js'
export * from './clock.js'
export * from './remote/contract.js'
export * from './remote/typert-host.js'
export * from './tools/stagewatch-suggest.js'
export * from './service/stagewatch-service.js'
export * from './service/task-from-suggestion.js'
export * from './github/index.js'
export * from './watcher/index.js'

import { systemClock } from './clock.js'
import { defaultIdGenerator } from './model/ids.js'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { openStageWatchStore } from './storage/stagewatch-store.js'
import { StageWatchService } from './service/stagewatch-service.js'
import { installStagewatchSuggestTool } from './tools/stagewatch-suggest.js'
import { githubCredentialFromContext, staticGitHubToken } from './github/credential.js'
import { GitHubHttpClient } from './github/http.js'
import { GitHubWatchProviderImpl, type GitHubWatchProvider } from './github/provider.js'
import { cordisIntervalScheduler } from './watcher/scheduler-port.js'
import { WatchCheckRunnerImpl } from './watcher/coordinator.js'
import { WatchScheduler } from './watcher/watch-scheduler.js'
import { reconcileNotifications } from './notification/projector.js'

/**
 * dsh-stagewatch — host plugin entry (P2.5 wiring).
 *
 *   1. opens the `stagewatch` storage-domain sidecar,
 *   2. builds the READ-ONLY GitHub provider (token optional — when the
 *      harness credentials service is absent, unauthenticated public mode),
 *   3. wires StageWatchService + WatchScheduler (real `ctx.interval`),
 *   4. startup re-arm: every durable enabled task is armed exactly once,
 *      disabled/deleted tasks are never armed,
 *   5. installs the `stagewatch_suggest` tool on later-created agents.
 *
 * No notifications (P2.6), no resume, no GitHub writes, no Harness Core
 * changes.
 */
export const name = 'dsh-stagewatch'

export const inject = ['storageDomain', 'timer']

export async function apply(ctx: Context): Promise<void> {
  const store = await openStageWatchStore(ctx.storageDomain)
  const deps = { clock: systemClock, idGen: defaultIdGenerator }
  const log = (message: string, fields: Record<string, string>) => {
    ctx.logger.info(`[stagewatch] ${message} ${JSON.stringify(fields)}`)
  }

  const provider = buildGitHubProvider(ctx)

  // Scheduler wiring: the coordinator's stale check reads the scheduler's
  // generation; the scheduler routes ticks to the coordinator.
  // eslint-disable-next-line prefer-const -- circular reference requires a mutable capture
  let scheduler: WatchScheduler
  const coordinator = new WatchCheckRunnerImpl({
    store,
    provider,
    clock: deps.clock,
    idGen: deps.idGen,
    isStale: (taskId, generation) => scheduler.generation(taskId) !== generation,
    log,
  })
  scheduler = new WatchScheduler(cordisIntervalScheduler(ctx), coordinator, { log })

  new StageWatchService(ctx, store, deps, scheduler)
  ctx.provide('stagewatchScheduler', scheduler)

  // Startup re-arm: durable truth decides what is scheduled.
  for (const task of store.tasks.listEnabled()) {
    scheduler.arm(task)
  }

  // Startup reconciliation (P2.6): durable WatchEvents that predate this
  // version (or a crash between EVENTS and SNAPSHOT) get their Notification
  // materialized now. Deleted-task orphan events are skipped without
  // resurrection; restart never duplicates.
  const reconciled = await reconcileNotifications(store, log)
  if (reconciled.materialized > 0 || reconciled.skipped > 0) {
    log('stagewatch: notification reconciliation', {
      materialized: String(reconciled.materialized),
      skipped: String(reconciled.skipped),
    })
  }

  ctx.effect(() => installStagewatchSuggestTool(ctx, store), 'stagewatch.tools')
  ctx.effect(
    () => () => {
      scheduler.dispose()
      void store.close()
    },
    'stagewatch.teardown',
  )
}

function buildGitHubProvider(ctx: Context): GitHubWatchProvider {
  const credentials = ctx.get('credentials') as CredentialProvider | undefined
  const credentialProvider =
    credentials === undefined
      ? staticGitHubToken(null)
      : githubCredentialFromContext({ credentials })
  return new GitHubWatchProviderImpl(new GitHubHttpClient(), credentialProvider)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host-side scheduler seam (diagnostics/tests; not an RPC). */
    stagewatchScheduler: WatchScheduler
  }
}
