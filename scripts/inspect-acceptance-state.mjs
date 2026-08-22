// Acceptance-only READ-ONLY state inspector (P2.7, docs/PHASE2-UI-ACCEPTANCE.md).
//
// Prints the durable StageWatch state of the ISOLATED acceptance storage at
// <project>/.acceptance/home/storages through the real repositories. Never
// mutates anything; no credentials, no GitHub, never touches the real DSH_HOME.
//
// Usage (from the project root, after `npm run build`):
//   node scripts/inspect-acceptance-state.mjs
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import { openStageWatchStore } from '../lib/index.js'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const storageRoot = join(rootDir, '.acceptance', 'home', 'storages')

const ctx = new Context()
await ctx.plugin(Storage)
await ctx.plugin(storageJson, { root: storageRoot })
await ctx.plugin(storageDomain, { backend: 'json' })
const store = await openStageWatchStore(ctx.storageDomain)

try {
  const events = [...store.tables.events.entries()].map(([, record]) => ({
    id: record.id,
    taskId: record.taskId,
    type: record.type,
    createdAt: record.createdAt,
  }))
  console.log(
    JSON.stringify(
      {
        suggestions: store.suggestions.list().map((s) => ({ id: s.id, turn: s.originatingTurnId })),
        tasks: store.tasks.list().map((t) => ({
          id: t.id,
          enabled: t.enabled,
          snapshotState: t.lastSuccessfulSnapshot === null ? null : t.lastSuccessfulSnapshot.state,
        })),
        events,
        notifications: store.notifications.list().map((n) => ({
          id: n.id,
          summary: n.summary,
          acknowledgedAt: n.acknowledgedAt,
        })),
      },
      null,
      2,
    ),
  )
} finally {
  await store.close()
  await ctx.fiber.dispose()
}
