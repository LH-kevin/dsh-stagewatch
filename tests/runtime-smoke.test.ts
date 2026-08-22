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
import type { Agent } from '@deepseek-ai/dsh-agent'
import { TYPERT } from '../src/remote/typert-host'
import { installStagewatchSuggestTool } from '../src/tools/stagewatch-suggest'
import * as plugin from '../src/index'

/**
 * Real Harness runtime smoke (P2.3) — in-process, REAL packages at the exact
 * baseline (0.1.1-rc.2), no mocks of harness services:
 *   1. host plugin loads and provides ctx.stagewatch
 *   2. the TYPERT host artifact registers in the REAL typert registry
 *   3. the REAL host gateway dispatches stagewatch/* endpoints
 *   4. createWatchTask persists exactly one task; reopen = refresh recovery
 *   5. the suggest-tool installs on agent/created (real wiring hooks)
 *   6. the BUILT client bundle mounts $mount + assistant-actions entry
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

    // Mount with stub client services.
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
    }
    await mod.apply(clientCtx)
    expect(mounted).toHaveLength(1)
    const contribution = mounted[0] as { package: string; descriptors: unknown[] }
    expect(contribution.package).toBe('dsh-stagewatch')
    expect(contribution.descriptors.length).toBe(7)
    expect(registrations[0]?.opts.id).toBe('stagewatch')
    expect(registrations[0]?.opts.order).toBe(20)
    expect(typeof registrations[0]?.component).toBe('function')
  })
})
