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

import { systemClock } from './clock.js'
import { defaultIdGenerator } from './model/ids.js'
import { openStageWatchStore } from './storage/stagewatch-store.js'
import { StageWatchService } from './service/stagewatch-service.js'
import { installStagewatchSuggestTool } from './tools/stagewatch-suggest.js'

/**
 * dsh-stagewatch — host plugin entry.
 *
 * P2.3 wiring:
 *   1. opens the `stagewatch` storage-domain sidecar (requires the harness
 *      storage-domain stack; non-web profiles must insert the storage rows),
 *   2. provides `ctx.stagewatch` (StageWatchService — server-authoritative
 *      RPC; Typert descriptors ship via `exports["./typert"]` and are
 *      registered by dsh-typert-loader, the gateway claims the endpoints via
 *      the service's @Remote markers),
 *   3. installs the `stagewatch_suggest` tool on every later-created agent.
 *
 * No scheduler, no GitHub access, no notification generation (P2.4+).
 */
export const name = 'dsh-stagewatch'

export const inject = ['storageDomain']

export async function apply(ctx: Context): Promise<void> {
  const store = await openStageWatchStore(ctx.storageDomain)
  ctx.effect(() => () => {
    void store.close()
  }, 'stagewatch.store')
  const deps = { clock: systemClock, idGen: defaultIdGenerator }
  const service = new StageWatchService(ctx, store, deps)
  void service
  ctx.effect(() => installStagewatchSuggestTool(ctx, store), 'stagewatch.tools')
}
