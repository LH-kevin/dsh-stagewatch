// Acceptance-only fixture seeder (P2.7, docs/PHASE2-UI-ACCEPTANCE.md).
//
// Seeds ONE durable StageWatch suggestion + task + WatchEvent + Notification
// into the ISOLATED acceptance storage at <project>/.acceptance/home/storages
// (the same `$DSH_HOME/storages` the isolated `dsh --profile web` instance
// reads). Uses the REAL storage stack + StageWatch repository/projector
// contract. NO production RPC, NO credentials, NO GitHub request, and it
// NEVER touches the user's real DSH_HOME.
//
// Idempotent: refuses to double-seed when a suggestion already exists.
//
// Usage (from the project root, after `npm run build`):
//   node scripts/seed-acceptance-notification.mjs
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import { openStageWatchStore } from '../lib/index.js'
import { materializeNotification } from '../lib/notification/projector.js'
import { diff, changeFingerprint } from '../lib/watcher/diff.js'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const storageRoot = join(rootDir, '.acceptance', 'home', 'storages')
await mkdir(storageRoot, { recursive: true })

const ctx = new Context()
await ctx.plugin(Storage)
await ctx.plugin(storageJson, { root: storageRoot })
await ctx.plugin(storageDomain, { backend: 'json' })
const store = await openStageWatchStore(ctx.storageDomain)

try {
  if (store.notifications.list().length > 0) {
    console.log('acceptance storage already carries a notification; refusing to double-seed.')
    process.exit(0)
  }
  const suggestion = await store.suggestions.create({
    provider: 'github',
    target: { kind: 'github_pull_request', repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 },
    reason: '存在同范围竞争 PR，等待关闭或合并',
    suggestedConditions: [{ category: 'competing_pr' }],
    suggestedIntervalMinutes: 60,
    originatingSessionId: 'acceptance-session',
    originatingTurnId: '10',
  })
  // Disabled task: the fixture drives the notification UI only; the acceptance
  // web instance must NOT start GitHub polling for it.
  const task = await store.tasks.create({
    provider: 'github',
    target: suggestion.target,
    conditions: suggestion.suggestedConditions,
    intervalMinutes: 60,
    suggestionId: suggestion.id,
    originatingSessionId: suggestion.originatingSessionId,
    originatingTurnId: suggestion.originatingTurnId,
  })
  await store.tasks.disable(task.id)

  const open = {
    kind: 'pull_request',
    state: 'open',
    merged: false,
    draft: false,
    updatedAt: '2026-01-02T03:04:05.000Z',
    reviewState: null,
    checkState: 'pending',
    latestRelevantComment: null,
  }
  const merged = {
    ...open,
    state: 'closed',
    merged: true,
    updatedAt: '2026-01-02T04:04:05.000Z',
  }
  const change = diff(open, merged)[0]
  const event = await store.events.append({
    taskId: task.id,
    type: change.type,
    dedupeKey: `${task.id}:${change.type}:${changeFingerprint(change)}`,
    previous: change.previous,
    current: change.current,
  })
  const notification = await materializeNotification(store, task, event, change)
  console.log('seeded acceptance fixture:')
  console.log(`  suggestion  = ${suggestion.id}`)
  console.log(`  task        = ${task.id} (disabled)`)
  console.log(`  event       = ${event.id} (${event.type})`)
  console.log(`  notification= ${notification.id} unread summary="${notification.summary}"`)
  console.log(`storage root = ${storageRoot}`)
} finally {
  await store.close()
  await ctx.fiber.dispose()
}
