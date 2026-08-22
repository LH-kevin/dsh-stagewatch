import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import TimerService from '@deepseek-ai/cordis-plugin-timer'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { TYPERT } from '../src/remote/typert-host'
import { installStagewatchSuggestTool } from '../src/tools/stagewatch-suggest'
import { openStageWatchStore } from '../src/storage'
import * as plugin from '../src/index'
import { diff, changeFingerprint } from '../src/watcher/diff'
import { prSnapshot } from './fixtures'

/**
 * Real Harness runtime smoke (P2.3/P2.5) — in-process, REAL packages at the
 * exact baseline (0.1.1-rc.2), no mocks of harness services:
 *   1. host plugin loads and provides ctx.stagewatch + ctx.stagewatchScheduler
 *   2. the TYPERT host artifact registers in the REAL typert registry
 *   3. the REAL host gateway dispatches stagewatch/* endpoints
 *   4. createWatchTask persists exactly one task; reopen = refresh recovery
 *   5. the suggest-tool installs on agent/created (real wiring hooks)
 *   6. the BUILT client bundle mounts $mount + assistant-actions entry
 *   7. the REAL scheduler: startup re-arm of durable enabled tasks, disabled
 *      tasks not armed, dispose clears timers (no GitHub network — the
 *      provider is constructed unauthenticated and never fired).
 */

let roots: string[] = []

afterEach(async () => {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true }).catch(() => {})
  }
  roots = []
})

async function freshRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'stagewatch-smoke-'))
  roots.push(root)
  return root
}

async function composeHost(root: string) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root })
  await ctx.plugin(storageDomain, { backend: 'json' })
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(TimerService)
  await ctx.plugin({ name: plugin.name, inject: plugin.inject, apply: plugin.apply })
  return ctx
}

describe('real Harness runtime smoke', () => {
  it('host plugin loads, RPC dispatches through the real gateway, task survives reopen', async () => {
    const root = await freshRoot()
    const ctx = await composeHost(root)
    try {
      // 1. Host plugin load: service provided and domain opened by the plugin.
      expect(ctx.stagewatch).toBeDefined()

      // 2. TYPERT host artifact registers in the real registry (loader path).
      await ctx.typert.register(TYPERT)
      expect(ctx.typert.local.get('stagewatch/createWatchTask')).toBeDefined()

      // 3. Persist a suggestion through the plugin-owned store.
      const store = ctx.stagewatch.store
      const suggestion = await store.suggestions.create({
        provider: 'github',
        target: { kind: 'github_pull_request', repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 },
        reason: '存在同范围竞争 PR',
        suggestedConditions: [{ category: 'competing_pr' }],
        suggestedIntervalMinutes: 60,
        originatingSessionId: 'session-smoke' as never,
        originatingTurnId: '3' as never,
      })

      // 4. REAL gateway dispatch: createWatchTask.
      const result = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'createWatchTask',
        args: { request: { suggestionId: suggestion.id } },
      })
      expect(result).toMatchObject({ ok: true, value: { suggestionId: suggestion.id, enabled: true } })
      const taskId = (result as { ok: true; value: { id: string } }).value.id

      // Idempotent through the gateway: second call returns the same task.
      const again = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'createWatchTask',
        args: { request: { suggestionId: suggestion.id } },
      })
      expect(again).toMatchObject({ ok: true, value: { id: taskId } })

      // listWatchSuggestions via the gateway (turn query contract). The host
      // gateway returns the business result directly (the client carrier adds
      // the outer RemoteResult envelope).
      const listed = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'listWatchSuggestions',
        args: { request: { sessionId: 'session-smoke', turn: '3' } },
      })
      expect(listed).toMatchObject({ ok: true, value: [{ id: suggestion.id }] })
    } finally {
      await ctx.fiber.dispose()
    }

    // 5. Refresh recovery: a NEW host composition over the same root still
    //    shows exactly one persistent task.
    const ctx2 = await composeHost(root)
    try {
      await ctx2.typert.register(TYPERT)
      const store2 = ctx2.stagewatch.store
      expect(store2.tasks.list()).toHaveLength(1)
      expect(store2.tasks.listEnabled()).toHaveLength(1)
    } finally {
      await ctx2.fiber.dispose()
    }
  })

  it('installs stagewatch_suggest on agent/created through the real wiring hooks', async () => {
    const root = await freshRoot()
    const ctx = await composeHost(root)
    try {
      const dispose = installStagewatchSuggestTool(ctx, ctx.stagewatch.store)
      let registered: unknown
      const fakeAgent = {
        id: 'agent-1',
        ctx: {
          effect: (cb: () => unknown) => cb(),
          tools: {
            register: (tool: unknown) => {
              registered = tool
              return () => {}
            },
          },
        },
      }
      ctx.emit('agent/created', { agent: fakeAgent as unknown as Agent })
      expect(registered).toBeDefined()
      expect((registered as { name?: string }).name).toBe('stagewatch_suggest')
      dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('the BUILT client bundle mounts the remote and the assistant-actions entry', async () => {
    const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
    expect(bundle).toContain('window.__ModuleLoader__.load({')

    let captured: { id: string; factory: (require: (spec: string) => unknown) => unknown } | undefined
    const windowStub = {
      __ModuleLoader__: {
        load: (entry: { id: string; factory: (require: (spec: string) => unknown) => unknown }) => {
          captured = entry
        },
      },
    }
    // Evaluate the bundle as a plain script with our stub window.
    new Function('window', bundle)(windowStub)
    expect(captured).toBeDefined()
    expect(captured?.id).toBe('dsh-stagewatch')

    // Materialize the factory with a stub require for shell-seeded externals.
    const requireStub = (spec: string) => {
      if (spec === 'react') return {}
      if (spec === 'react/jsx-runtime') return { jsx: () => {}, jsxs: () => {} }
      throw new Error(`unexpected external: ${spec}`)
    }
    const mod = captured?.factory(requireStub) as { apply: (ctx: unknown) => void; inject: string[] }
    expect(typeof mod.apply).toBe('function')
    expect(Array.isArray(mod.inject)).toBe(true)

    // Mount with stub client services. apply() now nests the UI registration
    // in a plugin fiber (P2.7 FIX: the consuming fiber must declare
    // `remote.stagewatch` in its inject), so the stub needs `plugin`.
    const mounted: unknown[] = []
    const registrations: { opts: { id?: string; order?: number }; component: unknown }[] = []
    const clientCtx = {
      remote: {
        $mount: async (contribution: unknown) => {
          mounted.push(contribution)
          return async () => {}
        },
        stagewatch: {},
      },
      slots: {
        inject: (_key: string, cb: () => unknown) => cb(),
        register: (opts: { id?: string; order?: number }, component: unknown) => {
          registrations.push({ opts, component })
          return () => {}
        },
      },
      plugin: (opts: { apply: (ctx: unknown) => void }) => {
        opts.apply(clientCtx)
        return Promise.resolve()
      },
    }
    await mod.apply(clientCtx)
    expect(mounted).toHaveLength(1)
    const contribution = mounted[0] as { package: string; descriptors: unknown[] }
    expect(contribution.package).toBe('dsh-stagewatch')
    // P2.6: 7 management methods + listNotifications + getUnreadNotificationCount
    // + acknowledgeNotification.
    expect(contribution.descriptors.length).toBe(10)
    expect(registrations).toHaveLength(2)
    expect(registrations[0]?.opts.id).toBe('stagewatch')
    expect(registrations[0]?.opts.order).toBe(20)
    expect(typeof registrations[0]?.component).toBe('function')
    expect(registrations[1]?.opts.id).toBe('stagewatch-notifications')
    expect(registrations[1]?.opts.order).toBe(20)
    expect(typeof registrations[1]?.component).toBe('function')
  })

  it('the REAL scheduler re-arms durable enabled tasks on startup and clears on dispose', async () => {
    const root = await freshRoot()
    // Pre-seed: one enabled task and one disabled task on disk.
    {
      const seedCtx = new Context()
      await seedCtx.plugin(Storage)
      await seedCtx.plugin(storageJson, { root })
      await seedCtx.plugin(storageDomain, { backend: 'json' })
      const store = await openStageWatchStore(seedCtx.storageDomain)
      const suggestion = await store.suggestions.create({
        provider: 'github',
        target: { kind: 'github_pull_request', repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 },
        reason: 'waiting for merge',
        suggestedConditions: [{ category: 'waiting_for_merge' }],
        suggestedIntervalMinutes: 60,
        originatingSessionId: 'session-seed' as never,
        originatingTurnId: '1' as never,
      })
      await store.tasks.create({
        provider: 'github',
        target: suggestion.target,
        conditions: suggestion.suggestedConditions,
        intervalMinutes: 60,
        suggestionId: suggestion.id,
        originatingSessionId: suggestion.originatingSessionId,
        originatingTurnId: suggestion.originatingTurnId,
      })
      const other = await store.suggestions.create({
        provider: 'github',
        target: { kind: 'github_issue', repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37269 },
        reason: 'waiting for issue update',
        suggestedConditions: [{ category: 'waiting_for_issue_update' }],
        suggestedIntervalMinutes: 60,
        originatingSessionId: 'session-seed' as never,
        originatingTurnId: '1' as never,
      })
      const disabled = await store.tasks.create({
        provider: 'github',
        target: other.target,
        conditions: other.suggestedConditions,
        intervalMinutes: 60,
        suggestionId: other.id,
        originatingSessionId: other.originatingSessionId,
        originatingTurnId: other.originatingTurnId,
      })
      await store.tasks.disable(disabled.id)
      await store.close()
      await seedCtx.fiber.dispose()
    }
    // Real plugin boot over the same root: enabled task armed once, disabled not.
    const ctx = await composeHost(root)
    try {
      const scheduler = ctx.stagewatchScheduler
      expect(scheduler.armedCount).toBe(1)
      // Disable the armed task through the real service → timer cancelled.
      const tasks = ctx.stagewatch.store.tasks.list()
      const enabled = tasks.find((task) => task.enabled)!
      const disabled = await ctx.stagewatch.disableWatchTask({ taskId: enabled.id })
      expect(disabled.ok).toBe(true)
      expect(scheduler.armedCount).toBe(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('startup reconciliation + REAL gateway list/count/acknowledge for notifications', async () => {
    const root = await freshRoot()
    // Pre-seed a P2.5-era durable WatchEvent (no notification) on disk.
    {
      const seedCtx = new Context()
      await seedCtx.plugin(Storage)
      await seedCtx.plugin(storageJson, { root })
      await seedCtx.plugin(storageDomain, { backend: 'json' })
      const store = await openStageWatchStore(seedCtx.storageDomain)
      const suggestion = await store.suggestions.create({
        provider: 'github',
        target: { kind: 'github_pull_request', repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 },
        reason: 'waiting for merge',
        suggestedConditions: [{ category: 'waiting_for_merge' }],
        suggestedIntervalMinutes: 60,
        originatingSessionId: 'session-smoke' as never,
        originatingTurnId: '3' as never,
      })
      const task = await store.tasks.create({
        provider: 'github',
        target: suggestion.target,
        conditions: suggestion.suggestedConditions,
        intervalMinutes: 60,
        suggestionId: suggestion.id,
        originatingSessionId: suggestion.originatingSessionId,
        originatingTurnId: suggestion.originatingTurnId,
      })
      // The event must carry the REAL fingerprint so startup reconciliation
      // can reconstruct the change (no GitHub, no scheduler — a historical
      // durable fact).
      const change = diff(
        prSnapshot({ state: 'open', merged: false, draft: false }),
        prSnapshot({ state: 'closed', merged: true, draft: false }),
      )[0]!
      await store.events.append({
        taskId: task.id,
        type: change.type,
        dedupeKey: `${task.id}:${change.type}:${changeFingerprint(change)}`,
        previous: change.previous,
        current: change.current,
      })
      await store.close()
      await seedCtx.fiber.dispose()
    }
    // Real plugin boot: startup reconciliation materializes the notification.
    const ctx = await composeHost(root)
    try {
      await ctx.typert.register(TYPERT)
      const notifications = ctx.stagewatch.store.notifications.list()
      expect(notifications).toHaveLength(1)
      expect(notifications[0]?.summary).toBe('litellm PR #37677 已合并。')
      const id = notifications[0]!.id

      // REAL gateway dispatch: unread count → list → acknowledge → count 0.
      const before = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'getUnreadNotificationCount',
        args: { request: {} },
      })
      expect(before).toMatchObject({ ok: true, value: { count: 1 } })

      const listed = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'listNotifications',
        args: { request: { limit: 50 } },
      })
      expect(listed).toMatchObject({ ok: true, value: [{ id, acknowledgedAt: null }] })

      const acknowledged = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'acknowledgeNotification',
        args: { request: { notificationId: id } },
      })
      expect(acknowledged).toMatchObject({ ok: true, value: { id, acknowledgedAt: expect.any(String) } })

      const after = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'getUnreadNotificationCount',
        args: { request: {} },
      })
      expect(after).toMatchObject({ ok: true, value: { count: 0 } })

      // Idempotent acknowledge through the gateway.
      const again = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'acknowledgeNotification',
        args: { request: { notificationId: id } },
      })
      expect(again).toMatchObject({ ok: true, value: { id, acknowledgedAt: expect.any(String) } })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('final smoke: plugin host + suggest + RPC + client bundle + re-arm + reconciliation + cleanup', async () => {
    const root = await freshRoot()
    // Pre-seed: one enabled task with a durable WatchEvent but NO notification
    // (historical P2.5-era fact) so startup reconciliation must materialize it.
    {
      const seedCtx = new Context()
      await seedCtx.plugin(Storage)
      await seedCtx.plugin(storageJson, { root })
      await seedCtx.plugin(storageDomain, { backend: 'json' })
      const store = await openStageWatchStore(seedCtx.storageDomain)
      const suggestion = await store.suggestions.create({
        provider: 'github',
        target: { kind: 'github_pull_request', repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 },
        reason: 'waiting for merge',
        suggestedConditions: [{ category: 'waiting_for_merge' }],
        suggestedIntervalMinutes: 60,
        originatingSessionId: 'session-smoke' as never,
        originatingTurnId: '3' as never,
      })
      const task = await store.tasks.create({
        provider: 'github',
        target: suggestion.target,
        conditions: suggestion.suggestedConditions,
        intervalMinutes: 60,
        suggestionId: suggestion.id,
        originatingSessionId: suggestion.originatingSessionId,
        originatingTurnId: suggestion.originatingTurnId,
      })
      await store.tasks.update(task.id, {
        lastSuccessfulSnapshot: prSnapshot({ state: 'closed', merged: true, draft: false }),
      })
      const change = diff(
        prSnapshot({ state: 'open', merged: false, draft: false }),
        prSnapshot({ state: 'closed', merged: true, draft: false }),
      )[0]!
      await store.events.append({
        taskId: task.id,
        type: change.type,
        dedupeKey: `${task.id}:${change.type}:${changeFingerprint(change)}`,
        previous: change.previous,
        current: change.current,
      })
      await store.close()
      await seedCtx.fiber.dispose()
    }
    // Full plugin boot (real @deepseek-ai/dsh 0.1.1-rc.2 composition).
    const ctx = await composeHost(root)
    try {
      // Plugin host loads; service + scheduler provided.
      expect(ctx.stagewatch).toBeDefined()
      expect(ctx.stagewatchScheduler).toBeDefined()
      // TYPERT host artifact registers in the REAL registry; RPC mounted.
      await ctx.typert.register(TYPERT)
      expect(ctx.typert.local.get('stagewatch/listNotifications')).toBeDefined()
      expect(ctx.typert.local.get('stagewatch/acknowledgeNotification')).toBeDefined()
      // stagewatch_suggest installs on agent/created through real wiring.
      let registered: unknown
      const fakeAgent = {
        id: 'agent-final',
        ctx: {
          effect: (cb: () => unknown) => cb(),
          tools: { register: (tool: unknown) => { registered = tool; return () => {} } },
        },
      }
      ctx.emit('agent/created', { agent: fakeAgent as unknown as Agent })
      expect((registered as { name?: string } | undefined)?.name).toBe('stagewatch_suggest')
      // Startup re-arm: the enabled durable task is armed exactly once.
      expect(ctx.stagewatchScheduler.armedCount).toBe(1)
      // Startup reconciliation materialized exactly one notification.
      const notifications = ctx.stagewatch.store.notifications.list()
      expect(notifications).toHaveLength(1)
      expect(notifications[0]?.summary).toBe('litellm PR #37677 已合并。')
      // Gateway list/count/ack over the reconciled notification.
      const listed = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'listNotifications',
        args: { request: { limit: 50 } },
      })
      expect(listed).toMatchObject({ ok: true, value: [{ id: notifications[0]?.id }] })
      const count = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'getUnreadNotificationCount',
        args: { request: {} },
      })
      expect(count).toMatchObject({ ok: true, value: { count: 1 } })
      const ack = await ctx.typertGateway.invoke({
        namespace: 'stagewatch',
        method: 'acknowledgeNotification',
        args: { request: { notificationId: notifications[0]!.id } },
      })
      expect(ack).toMatchObject({ ok: true, value: { acknowledgedAt: expect.any(String) } })
      // Context dispose cleanup: timers cancelled.
      const scheduler = ctx.stagewatchScheduler
      expect(scheduler.armedCount).toBe(1)
      await ctx.fiber.dispose()
      expect(scheduler.armedCount).toBe(0)
    } finally {
      await ctx.fiber.dispose().catch(() => {})
    }
  })
})
