import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import type { DomainFacility } from '@deepseek-ai/dsh-storage-domain'

export interface TestStorageHandle {
  root: string
  ctx: Context
  facility: DomainFacility
  /** Disposes the context tree; removes the temp root when it was self-created. */
  close(): Promise<void>
}

/**
 * Compose the real Harness storage stack on an isolated temp root:
 * dsh-storage (hub) → dsh-storage-json (backend `json`) → dsh-storage-domain.
 * Never touches the user's DSH_HOME.
 */
export async function createTestStorage(root?: string): Promise<TestStorageHandle> {
  const storageRoot = root ?? (await mkdtemp(join(tmpdir(), 'stagewatch-test-')))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(
    { name: storageJson.name, apply: storageJson.apply, Config: storageJson.Config, inject: storageJson.inject },
    { root: storageRoot },
  )
  await ctx.plugin(
    { name: storageDomain.name, apply: storageDomain.apply, Config: storageDomain.Config, inject: storageDomain.inject },
    { backend: 'json' },
  )
  return {
    root: storageRoot,
    ctx,
    facility: ctx.storageDomain,
    async close() {
      await ctx.fiber.dispose()
      if (root === undefined) {
        await rm(storageRoot, { recursive: true, force: true })
      }
    },
  }
}
