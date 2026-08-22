import { afterEach, describe, expect, it } from 'vitest'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import * as plugin from '../src/index'

const openHandles: TestStorageHandle[] = []

afterEach(async () => {
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
})

describe('dsh-stagewatch host plugin', () => {
  it('mounts on a Cordis context with the storage-domain stack', async () => {
    const handle = await createTestStorage()
    openHandles.push(handle)
    const ctx = handle.ctx
    const fiber = await ctx.plugin({
      name: plugin.name,
      inject: plugin.inject,
      apply: plugin.apply,
    })
    expect(typeof fiber.dispose).toBe('function')
    // P2.3 wiring: the StageWatch service is provided on the context.
    expect(ctx.stagewatch).toBeDefined()
    await fiber.dispose()
  })

  it('exposes the browser-half contract (apply + inject)', async () => {
    const { apply, inject } = await import('../src/client')
    expect(typeof apply).toBe('function')
    expect(Array.isArray(inject)).toBe(true)
  })

  it('ships the bundle patch row', async () => {
    const { readFile } = await import('node:fs/promises')
    const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    expect(patch).toContain('- id: stagewatch')
    expect(patch).toContain("name: 'dsh-stagewatch'")
  })
})
