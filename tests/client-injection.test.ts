// Client injection contract regression (P2.7 FIX LOOP).
//
// Real-browser defect: both StageWatch slot entries crashed with
//   Error: cannot get property "remote.stagewatch" without inject
// Root cause verified against installed @deepseek-ai/cordis (0.1.1-rc.2):
//   - the client Remote service is a Cordis Service named `remote`
//     (tracker.associate = "remote"), so `ctx.remote.<ns>` resolves through
//     the traceable proxy to the context property `ctx["remote.<ns>"]`;
//   - `ctx["remote.<ns>"]` is only resolvable when the ACCESSING fiber
//     declares `remote.<ns>` in its `inject` (the activated fiber copies its
//     resolved inject services into `fiber.store`, which the resolution walk
//     consults); without the declaration the walk throws
//     `cannot get property "remote.<ns>" without inject`;
//   - first-party proof: dsh-client-ui-message-feedback injects
//     `["slots","remote","remote.messageFeedback","locale"]`, and
//     dsh-client-runtime injects `["connection","typert","remote",
//     "remote.commands"]`.
//
// These tests use REAL Cordis service resolution (Service subclasses named
// `remote` / `remote.<namespace>`, mirroring the api-gateway client contract
// `remoteServiceKey(ns) = "remote." + ns`), then load the REAL StageWatch
// client apply() with its exported inject declaration and exercise BOTH slot
// entries' inject faces — the exact point that crashed in the browser.
import { afterEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { STAGEWATCH_REMOTE } from '../src/remote/typert-client'
import * as client from '../src/client'

const openContexts: Context[] = []

afterEach(async () => {
  while (openContexts.length > 0) {
    const ctx = openContexts.pop()
    if (ctx) await ctx.fiber.dispose().catch(() => {})
  }
})

/**
 * Faithful node-side reproduction of the dsh-api-gateway client contract:
 * `ctx.remote` is a Service named "remote"; `$mount(contribution)` installs a
 * plugin fiber per namespace named `remote.<namespace>` that provides the
 * namespace Service (exactly like installNamespace/remoteServiceKey).
 */
class RemoteHarness extends Service {
  namespaces = new Map<string, unknown>()
  mountPromise: Promise<void> | null = null

  constructor(ctx: Context) {
    super(ctx, 'remote')
  }

  $mount(contribution: { package: string; descriptors: readonly { namespace: string }[] }): Promise<() => Promise<void>> {
    this.mountPromise = (async () => {
      const namespaces = new Set(contribution.descriptors.map((d) => d.namespace))
      for (const namespace of namespaces) {
        const fiber = this.ctx.plugin({
          name: `remote.${namespace}`,
          apply: (c: Context) => {
            this.namespaces.set(namespace, new NamespaceService(c, namespace))
          },
        })
        await fiber
      }
    })()
    return this.mountPromise.then(() => async () => {})
  }
}

class NamespaceService extends Service {
  namespace: string
  constructor(ctx: Context, namespace: string) {
    super(ctx, `remote.${namespace}`)
    this.namespace = namespace
  }
}

interface SlotRegistration {
  name: string
  id: string
  order?: number
  inject?: (...args: never[]) => Record<string, unknown>
  component: unknown
}

/** Runtime-style `ctx.slots` surface: inject defers until the slot declares. */
function makeSlots(registrations: SlotRegistration[]) {
  const pending: Array<() => unknown> = []
  return {
    inject: (_key: string, cb: () => unknown) => {
      pending.push(cb)
    },
    register: (opts: { name: string; id: string; order?: number; inject?: (...args: never[]) => Record<string, unknown> }, component: unknown) => {
      registrations.push({ ...opts, component })
      return () => {}
    },
    flush: () => {
      for (const cb of pending.splice(0)) cb()
    },
  }
}

function makeContext(): { ctx: Context; remote: RemoteHarness } {
  const ctx = new Context()
  openContexts.push(ctx)
  const remote = new RemoteHarness(ctx)
  return { ctx, remote }
}

describe('client injection contract (remote.stagewatch)', () => {
  it('reproduces the exact browser failure: ctx.remote.stagewatch without inject declaration throws', async () => {
    const { ctx, remote } = makeContext()
    await remote.$mount(STAGEWATCH_REMOTE)
    let read: (() => unknown) | undefined
    const fiber = ctx.plugin({
      name: 'without-declaration',
      inject: ['remote'],
      apply: (c: Context) => {
        read = () => c.remote.stagewatch
      },
    })
    await fiber
    expect(() => read!()).toThrow(/cannot get property "remote\.stagewatch" without inject/)
  })

  it('with remote.stagewatch declared in inject, ctx.remote.stagewatch resolves', async () => {
    const { ctx, remote } = makeContext()
    await remote.$mount(STAGEWATCH_REMOTE)
    let resolved: unknown
    const fiber = ctx.plugin({
      name: 'with-declaration',
      inject: ['remote', 'remote.stagewatch'],
      apply: (c: Context) => {
        resolved = c.remote.stagewatch
      },
    })
    await fiber
    expect(resolved).toBeDefined()
  })

  it('both StageWatch slot entries resolve ctx.remote.stagewatch under the real cordis contract', async () => {
    // The plugin's outer fiber mounts the namespace (no dependency on it);
    // the nested UI fiber declares `remote.stagewatch` — the browser contract.
    expect(client.inject).toContain('slots')
    expect(client.inject).toContain('remote')

    const { ctx, remote } = makeContext()
    const registrations: SlotRegistration[] = []
    const slots = makeSlots(registrations)
    ctx.provide('slots', slots as never)

    // Load the REAL client apply(): the outer fiber activates (slots+remote),
    // starts the self-mount, and creates the nested UI fiber which activates
    // only after the namespace is mounted.
    const fiber = ctx.plugin({ name: 'dsh-stagewatch', inject: client.inject, apply: client.apply })
    await fiber
    await remote.mountPromise
    // Let cordis process the namespace provision → UI fiber activation.
    await new Promise((resolve) => setTimeout(resolve, 0))
    slots.flush()

    expect(registrations.map((r) => r.id).sort()).toEqual(['stagewatch', 'stagewatch-notifications'])
    for (const registration of registrations) {
      // The inject face must resolve the REAL namespace service without
      // throwing `cannot get property "remote.stagewatch" without inject`.
      // (Assert in plain JS: vitest's expect() probes `asymmetricMatch` on the
      // value, which would re-enter the traced-service proxy.)
      expect(registration.inject).toBeDefined()
      const remoteValue = registration.inject!().remote as { namespace?: string } | undefined
      expect(remoteValue !== undefined && remoteValue !== null).toBe(true)
      expect(remoteValue?.namespace).toBe('stagewatch')
    }
  })
})
