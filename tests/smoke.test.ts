import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply, name } from '../src/index'
import * as client from '../src/client'

describe('dsh-stagewatch P2.1 skeleton', () => {
  it('mounts the host plugin on a Cordis context', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin({ name, apply })
    expect(typeof fiber.dispose).toBe('function')
    await fiber.dispose()
  })

  it('exposes the browser-half contract (apply + inject)', () => {
    expect(typeof client.apply).toBe('function')
    expect(Array.isArray(client.inject)).toBe(true)
  })

  it('ships the bundle patch row', async () => {
    const { readFile } = await import('node:fs/promises')
    const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    expect(patch).toContain('- id: stagewatch')
    expect(patch).toContain("name: 'dsh-stagewatch'")
  })
})
