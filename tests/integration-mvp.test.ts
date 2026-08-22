// Full-MVP integration suite (P2.7A) — proves P2.2–P2.6 compose correctly as
// one MVP. Real components only: storage-domain, StageWatchService,
// stagewatch_suggest tool, WatchTask/event/notification repositories,
// WatchScheduler + coordinator, fake GitHubWatchProvider (test adapter for the
// timer/provider seams), MeaningfulChangeDetector, NotificationProjector,
// and the REAL Typert gateway for RPC dispatch.
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  STAGEWATCH_SCHEMA_VERSION,
  openStageWatchStore,
  stagewatchDomainSpec,
} from '../src/storage'
import { StageWatchService } from '../src/service/stagewatch-service'
import { WatchScheduler } from '../src/watcher/watch-scheduler'
import { FakeScheduler } from '../src/watcher/scheduler-port'
import { WatchCheckRunnerImpl } from '../src/watcher/coordinator'
import { buildSuggestTool, SUGGEST_TOOL_NAME } from '../src/tools/stagewatch-suggest'
import { STAGEWATCH_INVOCATIONS, TYPERT } from '../src/remote/typert-host'
import { WATCH_EVENT_TYPES, type WatchEventType } from '../src/model/event'
import { diff, changeFingerprint } from '../src/watcher/diff'
import { formatNotification } from '../src/notification/formatter'
import { reconcileNotifications } from '../src/notification/projector'
import { watchSuggestionSchema } from '../src/model/suggestion'
import { watchTaskSchema } from '../src/model/task'
import { watchEventSchema } from '../src/model/event'
import { stageWatchNotificationSchema } from '../src/model/notification'
import { watchSnapshotSchema, type WatchSnapshot } from '../src/model/snapshot'
import type { GitHubWatchProvider } from '../src/github/provider'
import { GitHubServerError } from '../src/github/errors'
import type { WatchTarget } from '../src/model/target'
import type { WatchTask } from '../src/model/task'
import { watchEventId, watchTaskId } from '../src/model'
import { prTarget, fixedClockAt, makeSession, prSnapshot, sequentialIdGen, issueSnapshot } from './fixtures'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'

// ── harness ────────────────────────────────────────────────────────────────

const openHandles: TestStorageHandle[] = []
const ownedRoots: string[] = []

afterEach(async () => {
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
  for (const root of ownedRoots) {
    await rm(root, { recursive: true, force: true }).catch(() => {})
  }
  ownedRoots.length = 0
})

async function freshRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'stagewatch-mvp-'))
  ownedRoots.push(root)
  return root
}

/** Fake GitHub provider: snapshot/failure/gate seams, call counter. */
class StubProvider implements GitHubWatchProvider {
  calls = 0
  snapshot: WatchSnapshot = prSnapshot()
  failure: Error | null = null
  gate: (() => Promise<void>) | null = null
  async getSnapshot(target: WatchTarget): Promise<WatchSnapshot> {
    this.calls += 1
    if (this.gate) await this.gate()
    if (this.failure !== null) throw this.failure
    void target
    return this.snapshot
  }
}

interface Mvp {
  handle: TestStorageHandle
  store: Awaited<ReturnType<typeof openStageWatchStore>>
  provider: StubProvider
  fake: FakeScheduler
  scheduler: WatchScheduler
  service: StageWatchService
  session: Session
  agent: Agent
  tool: ReturnType<typeof buildSuggestTool>
}

/** Real composition: real storage stack + real service + real scheduler + fake provider. */
async function composeMvp(root?: string, turn = 10): Promise<Mvp> {
  const handle = await createTestStorage(root)
  openHandles.push(handle)
  await handle.ctx.plugin(TypertRegistry)
  await handle.ctx.plugin(TypertGatewayService)
  const clock = fixedClockAt('2026-01-02T03:04:05.000Z')
  const deps = { clock: clock.clock, idGen: sequentialIdGen('id').idGen }
  const store = await openStageWatchStore(handle.facility, deps)
  const provider = new StubProvider()
  const fake = new FakeScheduler()
  // eslint-disable-next-line prefer-const -- circular capture
  let scheduler!: WatchScheduler
  const coordinator = new WatchCheckRunnerImpl({
    store,
    provider,
    clock: deps.clock,
    idGen: deps.idGen,
    isStale: (taskId, generation) => scheduler.generation(taskId) !== generation,
  })
  scheduler = new WatchScheduler(fake, coordinator)
  const service = new StageWatchService(handle.ctx, store, deps, scheduler)
  const session = makeSession()
  session.append('turn/start', { turn })
  const agent = { id: session.id, session } as unknown as Agent
  const tool = buildSuggestTool(store)
  return { handle, store, provider, fake, scheduler, service, session, agent, tool }
}

const exec = (agent: Agent, signal = new AbortController().signal) =>
  ({ agent, signal, name: SUGGEST_TOOL_NAME } as never)

const suggestArgs = {
  target: { kind: 'github_pull_request', owner: 'BerriAI', repo: 'litellm', number: 37677 },
  reason: 'competing_pr',
  explanation: '存在同范围竞争 PR，等待关闭或合并',
}

/** Baseline snapshot: open PR, no draft, review pending, CI pending. */
function baselineSnapshot() {
  return prSnapshot({ state: 'open', merged: false, draft: false, reviewState: null, checkState: 'pending' })
}
/** One-change current: merged PR, CI unchanged (pending→pending = no ci event). */
function mergedSnapshot() {
  return prSnapshot({ state: 'closed', merged: true, draft: false, reviewState: null, checkState: 'pending' })
}

async function gateway(mvp: Mvp) {
  await mvp.handle.ctx.typert.register(TYPERT)
  return mvp.handle.ctx.typertGateway
}

function invoke(
  gateway: { invoke(request: { namespace: string; method: string; args: { request: Record<string, unknown> } }): Promise<unknown> },
  method: string,
  request: Record<string, unknown>,
) {
  return gateway.invoke({ namespace: 'stagewatch', method, args: { request } })
}

/** suggest → explicit createWatchTask → initial baseline. Returns durable ids. */
async function setupWatched(mvp: Mvp): Promise<{ taskId: string; suggestionId: string }> {
  mvp.provider.snapshot = baselineSnapshot()
  const g = await gateway(mvp)
  const result = await mvp.tool.execute(suggestArgs, exec(mvp.agent))
  const suggestionId = (result as { suggestionId: string }).suggestionId
  const created = await invoke(g, 'createWatchTask', { suggestionId })
  expect(created).toMatchObject({ ok: true, value: { enabled: true, suggestionId } })
  const taskId = (created as { ok: true; value: { id: string } }).value.id
  await mvp.scheduler.flushPendingChecks()
  return { taskId, suggestionId }
}

// ── golden end-to-end ───────────────────────────────────────────────────────

describe('full MVP integration', () => {
  it('full_mvp_consent_watch_change_notification_flow', async () => {
    const root = await freshRoot()
    const a = await composeMvp(root)
    const gA = await gateway(a)
    a.provider.snapshot = baselineSnapshot()

    // Step 1 — Suggest (real agent turn: session A, turn 10).
    const suggestResult = await a.tool.execute(suggestArgs, exec(a.agent))
    expect(suggestResult).toMatchObject({ status: 'suggested' })
    const suggestion = a.store.suggestions.list()[0]!
    expect(suggestion.originatingSessionId).toBe(String(a.session.id))
    expect(suggestion.originatingTurnId).toBe('10')
    // Explicit-consent final regression: suggestion alone starts NOTHING.
    expect(a.store.tasks.list()).toHaveLength(0)
    expect(a.scheduler.armedCount).toBe(0)
    expect(a.fake.size).toBe(0)
    expect(a.provider.calls).toBe(0)
    expect([...a.store.tables.events.entries()]).toHaveLength(0)
    expect(a.store.notifications.list()).toHaveLength(0)

    // Step 2 — Explicit user click (real gateway RPC) → exactly one task.
    const created = await invoke(gA, 'createWatchTask', { suggestionId: suggestion.id })
    expect(created).toMatchObject({ ok: true, value: { enabled: true, suggestionId: suggestion.id } })
    const taskId = (created as { ok: true; value: { id: string } }).value.id
    expect(a.store.tasks.list()).toHaveLength(1)
    expect(a.scheduler.armedCount).toBe(1)
    expect(a.fake.size).toBe(1)

    // Step 3 — Initial baseline: first snapshot is NOT a change.
    await a.scheduler.flushPendingChecks()
    const baseline = a.store.tasks.get(watchTaskId(taskId))!
    expect(baseline.lastSuccessfulSnapshot).toMatchObject({ state: 'open', draft: false, checkState: 'pending' })
    expect(a.provider.calls).toBe(1)
    expect(a.store.events.listByTask(watchTaskId(taskId))).toHaveLength(0)
    expect(a.store.notifications.list()).toHaveLength(0)

    // Repeated + concurrent creates → still exactly one task and one timer,
    // and (baseline already established) no additional provider fetches.
    const repeats = await Promise.all(
      [1, 2, 3, 4].map(() => invoke(gA, 'createWatchTask', { suggestionId: suggestion.id })),
    )
    for (const r of repeats) expect(r).toMatchObject({ ok: true, value: { id: taskId } })
    expect(a.store.tasks.list()).toHaveLength(1)
    expect(a.scheduler.armedCount).toBe(1)
    expect(a.provider.calls).toBe(1)

    // Step 4 — Meaningful change: merged → events durable → notifications
    // durable → snapshot advances.
    a.provider.snapshot = mergedSnapshot()
    await a.scheduler.checkNow(watchTaskId(taskId))
    const events = a.store.events.listByTask(watchTaskId(taskId))
    const notifications = a.store.notifications.list()
    expect(events.map((e) => e.type)).toEqual(['state-change'])
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.eventId).toBe(events[0]?.id)
    expect(notifications[0]?.summary).toBe('litellm PR #37677 已合并。')
    expect(a.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ merged: true })

    // Step 5 — Notification RPC (real gateway): list + unread count.
    const listed = await invoke(gA, 'listNotifications', { limit: 50 })
    expect(listed).toMatchObject({ ok: true, value: [{ id: notifications[0]?.id, acknowledgedAt: null }] })
    const countBefore = await invoke(gA, 'getUnreadNotificationCount', {})
    expect(countBefore).toMatchObject({ ok: true, value: { count: 1 } })

    // Step 6 — Acknowledge: durable, decreases exactly once, idempotent.
    const ack = await invoke(gA, 'acknowledgeNotification', { notificationId: notifications[0]!.id })
    expect(ack).toMatchObject({ ok: true, value: { id: notifications[0]?.id, acknowledgedAt: expect.any(String) } })
    const countAfter = await invoke(gA, 'getUnreadNotificationCount', {})
    expect(countAfter).toMatchObject({ ok: true, value: { count: 0 } })
    const ackAgain = await invoke(gA, 'acknowledgeNotification', { notificationId: notifications[0]!.id })
    expect(ackAgain).toMatchObject({
      ok: true,
      value: { id: notifications[0]?.id, acknowledgedAt: (ack as { ok: true; value: { acknowledgedAt: string } }).value.acknowledgedAt },
    })
    const countStable = await invoke(gA, 'getUnreadNotificationCount', {})
    expect(countStable).toMatchObject({ ok: true, value: { count: 0 } })

    // Step 7 — Restart: close composition A, reopen the SAME storage root.
    await a.handle.close()
    const b = await composeMvp(root)
    const gB = await gateway(b)
    const recovered = b.store.tasks.get(watchTaskId(taskId))!
    expect(recovered).toBeDefined()
    expect(recovered.enabled).toBe(true)
    expect(recovered.lastSuccessfulSnapshot).toMatchObject({ merged: true })
    expect(b.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    const notificationsB = b.store.notifications.list()
    expect(notificationsB).toHaveLength(1)
    expect(notificationsB[0]?.acknowledgedAt).not.toBeNull()
    // Plugin-style startup re-arm: exactly one timer for the enabled task.
    for (const task of b.store.tasks.listEnabled()) b.scheduler.arm(task)
    expect(b.scheduler.armedCount).toBe(1)
    expect(b.fake.size).toBe(1)
    // No duplicates across restart.
    expect(b.store.tasks.list()).toHaveLength(1)
    expect(b.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    expect(b.store.notifications.list()).toHaveLength(1)

    // Step 8 — Disable: timer cancelled; future provider change stays silent.
    const disabled = await invoke(gB, 'disableWatchTask', { taskId })
    expect(disabled).toMatchObject({ ok: true, value: { enabled: false } })
    expect(b.scheduler.armedCount).toBe(0)
    expect(b.fake.size).toBe(0)
    const callsBefore = b.provider.calls
    b.provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false, reviewState: null, checkState: 'failure' })
    await b.scheduler.checkNow(watchTaskId(taskId))
    expect(b.provider.calls).toBe(callsBefore)
    expect(b.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    expect(b.store.notifications.list()).toHaveLength(1)

    // Golden final assertions (all durable state read through composition B).
    expect(b.store.suggestions.list()).toHaveLength(1)
    expect(b.store.tasks.list()).toHaveLength(1)
    expect(b.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    expect(b.store.notifications.list()).toHaveLength(1)
  })

  it('suggesting_monitoring_does_not_start_monitoring', async () => {
    const mvp = await composeMvp(await freshRoot())
    const result = await mvp.tool.execute(suggestArgs, exec(mvp.agent))
    expect(result).toMatchObject({ status: 'suggested' })
    expect(mvp.store.tasks.list()).toHaveLength(0)
    expect(mvp.scheduler.armedCount).toBe(0)
    expect(mvp.fake.size).toBe(0)
    expect(mvp.provider.calls).toBe(0)
    expect([...mvp.store.tables.events.entries()]).toHaveLength(0)
    expect(mvp.store.notifications.list()).toHaveLength(0)
  })

  it('first_successful_snapshot_establishes_baseline_without_event', async () => {
    const mvp = await composeMvp(await freshRoot())
    const { taskId } = await setupWatched(mvp)
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).not.toBeNull()
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(0)
    expect(mvp.store.notifications.list()).toHaveLength(0)
  })

  // ── failure integration ───────────────────────────────────────────────────

  it('full_mvp_github_failure_is_non_semantic', async () => {
    const mvp = await composeMvp(await freshRoot())
    const { taskId } = await setupWatched(mvp)
    mvp.provider.failure = new GitHubServerError(503, 'boom')
    await mvp.scheduler.checkNow(watchTaskId(taskId))
    const after = mvp.store.tasks.get(watchTaskId(taskId))!
    expect(after.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(0)
    expect(mvp.store.notifications.list()).toHaveLength(0)
    expect(after.enabled).toBe(true)
    expect(mvp.scheduler.armedCount).toBe(1)
    expect(mvp.fake.size).toBe(1)
    // Recovery: the next successful check continues normally.
    mvp.provider.failure = null
    mvp.provider.snapshot = mergedSnapshot()
    await mvp.scheduler.checkNow(watchTaskId(taskId))
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    expect(mvp.store.notifications.list()).toHaveLength(1)
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
  })

  it('full_mvp_notification_failure_blocks_snapshot_then_retry_converges', async () => {
    const mvp = await composeMvp(await freshRoot())
    const { taskId } = await setupWatched(mvp)
    mvp.provider.snapshot = mergedSnapshot()
    const originalCreate = mvp.store.notifications.createOrGet.bind(mvp.store.notifications)
    let projected = 0
    mvp.store.notifications.createOrGet = async (id, input) => {
      projected += 1
      if (projected === 1) throw new Error('injected notification persistence failure')
      return originalCreate(id, input)
    }
    await mvp.scheduler.checkNow(watchTaskId(taskId))
    // WatchEvent durable, Notification NOT durable, snapshot remains open.
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    expect(mvp.store.notifications.list()).toHaveLength(0)
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
    // Retry: existing event resolved, notification created once, snapshot advances.
    mvp.store.notifications.createOrGet = originalCreate
    await mvp.scheduler.checkNow(watchTaskId(taskId))
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    expect(mvp.store.notifications.list()).toHaveLength(1)
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
  })

  it('full_mvp_crash_after_notification_before_snapshot', async () => {
    const mvp = await composeMvp(await freshRoot())
    const { taskId } = await setupWatched(mvp)
    mvp.provider.snapshot = mergedSnapshot()
    const originalUpdate = mvp.store.tasks.update.bind(mvp.store.tasks)
    let failSnapshotWrite = true
    mvp.store.tasks.update = async (id, patch) => {
      if (failSnapshotWrite && patch.lastSuccessfulSnapshot !== undefined) {
        failSnapshotWrite = false
        throw new Error('injected snapshot write failure')
      }
      return originalUpdate(id, patch)
    }
    await mvp.scheduler.checkNow(watchTaskId(taskId))
    // WatchEvent durable, Notification durable, snapshot NOT advanced.
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    expect(mvp.store.notifications.list()).toHaveLength(1)
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
    // Retry: counts unchanged, snapshot advances, no duplication.
    mvp.store.tasks.update = originalUpdate
    await mvp.scheduler.checkNow(watchTaskId(taskId))
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(1)
    expect(mvp.store.notifications.list()).toHaveLength(1)
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
  })

  it('full_mvp_disable_drops_inflight_result', async () => {
    const mvp = await composeMvp(await freshRoot())
    const { taskId } = await setupWatched(mvp)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mvp.provider.gate = async () => {
      await gate
    }
    mvp.provider.snapshot = mergedSnapshot()
    const check = mvp.scheduler.checkNow(watchTaskId(taskId))
    await new Promise((resolve) => setTimeout(resolve, 10))
    const disabled = await mvp.service.disableWatchTask({ taskId })
    expect(disabled.ok).toBe(true)
    release()
    await check
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(0)
    expect(mvp.store.notifications.list()).toHaveLength(0)
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
    expect(mvp.scheduler.armedCount).toBe(0)
    expect(mvp.fake.size).toBe(0)
  })

  it('full_mvp_delete_drops_inflight_and_stays_deleted', async () => {
    const mvp = await composeMvp(await freshRoot())
    const { taskId } = await setupWatched(mvp)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mvp.provider.gate = async () => {
      await gate
    }
    mvp.provider.snapshot = mergedSnapshot()
    const check = mvp.scheduler.checkNow(watchTaskId(taskId))
    await new Promise((resolve) => setTimeout(resolve, 10))
    const deleted = await mvp.service.deleteWatchTask({ taskId })
    expect(deleted.ok && deleted.value.deleted).toBe(true)
    release()
    await check
    expect(mvp.store.tasks.get(watchTaskId(taskId))).toBeUndefined()
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(0)
    expect(mvp.store.notifications.list()).toHaveLength(0)
    expect(mvp.scheduler.armedCount).toBe(0)
  })

  it('full_mvp_reenable_fresh_baseline_no_backfill_and_stale_generation_discarded', async () => {
    const mvp = await composeMvp(await freshRoot())
    const { taskId } = await setupWatched(mvp)
    // Gen-1 fetch starts (gated) and will return the OLD open snapshot.
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mvp.provider.gate = async () => {
      await gate
    }
    const gen1 = mvp.scheduler.checkNow(watchTaskId(taskId))
    await new Promise((resolve) => setTimeout(resolve, 10))
    // Disable → enable: fresh baseline (snapshot cleared), NEW generation.
    const disabled = await mvp.service.disableWatchTask({ taskId })
    expect(disabled.ok && disabled.value.enabled).toBe(false)
    expect(mvp.scheduler.armedCount).toBe(0)
    mvp.provider.gate = null
    mvp.provider.snapshot = mergedSnapshot()
    const enabled = await mvp.service.enableWatchTask({ taskId })
    expect(enabled.ok && enabled.value.enabled).toBe(true)
    expect(enabled.ok && enabled.value.lastSuccessfulSnapshot).toBeNull()
    expect(mvp.scheduler.armedCount).toBe(1)
    await mvp.scheduler.flushPendingChecks() // gen-2 fresh baseline = merged
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
    // No backfill for the disabled gap.
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(0)
    expect(mvp.store.notifications.list()).toHaveLength(0)
    // Gen-1 resolves — discarded.
    release()
    await gen1
    expect(mvp.store.tasks.get(watchTaskId(taskId))?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
    expect(mvp.store.events.listByTask(watchTaskId(taskId))).toHaveLength(0)
    expect(mvp.store.notifications.list()).toHaveLength(0)
  })

  // ── startup reconciliation integration ────────────────────────────────────

  it('full_mvp_startup_reconciliation_materializes_history_once', async () => {
    const root = await freshRoot()
    {
      const a = await composeMvp(root)
      const { taskId } = await setupWatched(a)
      // Historical P2.5-era durable event WITHOUT a notification (the projector
      // did not exist then). Written directly through the real repository.
      const change = diff(baselineSnapshot(), mergedSnapshot())[0]!
      await a.store.events.append({
        taskId: watchTaskId(taskId),
        type: change.type,
        dedupeKey: `${taskId}:${change.type}:${changeFingerprint(change)}`,
        previous: change.previous,
        current: change.current,
      })
      expect(a.store.notifications.list()).toHaveLength(0)
      await a.handle.close()
    }
    // Restart #1: startup reconciliation materializes exactly one.
    {
      const b = await composeMvp(root)
      const result = await reconcileNotifications(b.store)
      expect(result.materialized).toBe(1)
      expect(b.store.notifications.list()).toHaveLength(1)
      await b.handle.close()
    }
    // Restart #2: still exactly one.
    {
      const c = await composeMvp(root)
      const result = await reconcileNotifications(c.store)
      expect(result.materialized).toBe(0)
      expect(c.store.notifications.list()).toHaveLength(1)
    }
  })

  it('full_mvp_reconciliation_disabled_task_event_still_reconciles', async () => {
    const root = await freshRoot()
    {
      const a = await composeMvp(root)
      const { taskId } = await setupWatched(a)
      const change = diff(baselineSnapshot(), mergedSnapshot())[0]!
      await a.store.events.append({
        taskId: watchTaskId(taskId),
        type: change.type,
        dedupeKey: `${taskId}:${change.type}:${changeFingerprint(change)}`,
        previous: change.previous,
        current: change.current,
      })
      await a.store.tasks.disable(watchTaskId(taskId))
      await a.handle.close()
    }
    const b = await composeMvp(root)
    const result = await reconcileNotifications(b.store)
    expect(result.materialized).toBe(1)
    expect(b.store.notifications.list()).toHaveLength(1)
  })

  it('full_mvp_reconciliation_deleted_orphan_does_not_resurrect', async () => {
    const root = await freshRoot()
    {
      const a = await composeMvp(root)
      const { taskId } = await setupWatched(a)
      const change = diff(baselineSnapshot(), mergedSnapshot())[0]!
      await a.store.events.append({
        taskId: watchTaskId(taskId),
        type: change.type,
        dedupeKey: `${taskId}:${change.type}:${changeFingerprint(change)}`,
        previous: change.previous,
        current: change.current,
      })
      await a.store.tasks.delete(watchTaskId(taskId))
      await a.handle.close()
    }
    const b = await composeMvp(root)
    const result = await reconcileNotifications(b.store)
    expect(result.materialized).toBe(0)
    expect(b.store.notifications.list()).toHaveLength(0)
    expect(b.store.tasks.list()).toHaveLength(0) // task not resurrected
  })

  // ── final audits ──────────────────────────────────────────────────────────

  it('audit_every_watch_event_type_has_a_deterministic_formatter', () => {
    const task = { target: prTarget } as WatchTask
    const cases: Array<{ type: WatchEventType; previous: WatchSnapshot; current: WatchSnapshot }> = [
      { type: 'state-change', previous: prSnapshot({ state: 'open', merged: false, draft: false }), current: prSnapshot({ state: 'closed', merged: true, draft: false }) },
      { type: 'draft-change', previous: prSnapshot({ draft: true }), current: prSnapshot({ draft: false }) },
      { type: 'review-change', previous: prSnapshot({ reviewState: null }), current: prSnapshot({ reviewState: 'APPROVED' }) },
      { type: 'ci-change', previous: prSnapshot({ checkState: 'pending' }), current: prSnapshot({ checkState: 'success' }) },
      {
        type: 'comment',
        previous: prSnapshot({ latestRelevantComment: null }),
        current: prSnapshot({
          latestRelevantComment: { id: 'c1', author: 'owner', authorRole: 'maintainer', createdAt: '2026-01-02T03:04:06.000Z', body: 'please rebase' },
        }),
      },
      { type: 'labels-change', previous: issueSnapshot({ labels: ['bug'] }), current: issueSnapshot({ labels: ['bug', 'agent'] }) },
      { type: 'assignees-change', previous: issueSnapshot({ assignees: ['alice'] }), current: issueSnapshot({ assignees: ['alice', 'bob'] }) },
      {
        type: 'linked-pr-change',
        previous: issueSnapshot({ linkedPullRequests: [] }),
        current: issueSnapshot({
          linkedPullRequests: [{ repository: { owner: 'BerriAI', repo: 'litellm' }, number: 123, state: 'open' }],
        }),
      },
    ]
    const produced = new Set<WatchEventType>()
    for (const c of cases) {
      const changes = diff(c.previous, c.current)
      const match = changes.find((change) => change.type === c.type)
      expect(match, `diff must produce a ${c.type} change`).toBeDefined()
      produced.add(c.type)
      const summary = formatNotification(
        task,
        {
          id: watchEventId('ev'),
          taskId: watchTaskId('t'),
          type: match!.type,
          dedupeKey: 'audit',
          previous: match!.previous,
          current: match!.current,
          createdAt: '2026-01-02T03:04:05.000Z',
        },
        match!,
      )
      expect(summary.length).toBeGreaterThan(0)
    }
    // Every reachable WatchEventType formats; the formatter covers exactly the
    // union (no stale unreachable types, no missing type).
    expect([...produced].sort()).toEqual([...WATCH_EVENT_TYPES].sort())
  })

  it('audit_remote_surface_is_exactly_the_ten_contract_methods', () => {
    const methods = STAGEWATCH_INVOCATIONS.map((d) => d.method).sort()
    expect(methods).toEqual(
      [
        'acknowledgeNotification',
        'createWatchTask',
        'deleteWatchTask',
        'disableWatchTask',
        'enableWatchTask',
        'getUnreadNotificationCount',
        'getWatchTask',
        'listNotifications',
        'listWatchSuggestions',
        'listWatchTasks',
      ].sort(),
    )
    const forbidden = [
      'createWatchTaskFromTarget',
      'pollGitHub',
      'forcePollTarget',
      'createNotification',
      'createWatchEvent',
      'setAcknowledgedAt',
      'resumeAgent',
    ]
    for (const entry of forbidden) expect(methods).not.toContain(entry)
  })

  it('audit_durable_schema_version_1_and_no_credential_fields', () => {
    expect(STAGEWATCH_SCHEMA_VERSION).toBe(1)
    expect(Object.keys(stagewatchDomainSpec.tables).sort()).toEqual(['events', 'notifications', 'suggestions', 'tasks'])
    const fields = new Set<string>()
    for (const schema of [
      watchSuggestionSchema,
      watchTaskSchema,
      watchEventSchema,
      stageWatchNotificationSchema,
      watchSnapshotSchema,
    ]) {
      collectFieldNames(schema, fields)
    }
    const forbidden = ['token', 'credential', 'authorization', 'password', 'secret', 'headers', 'raw']
    for (const name of fields) {
      const lower = name.toLowerCase()
      for (const needle of forbidden) {
        expect(lower, `durable field ${name} must not match ${needle}`).not.toContain(needle)
      }
    }
  })

  it('audit_github_source_expresses_only_get', async () => {
    const dir = new URL('../src/github/', import.meta.url)
    for (const file of await readdir(dir)) {
      if (!file.endsWith('.ts')) continue
      const source = await readFile(new URL(file, dir), 'utf8')
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        expect(source, `${file} must not express ${method}`).not.toContain(method)
      }
    }
    const http = await readFile(new URL('http.ts', dir), 'utf8')
    expect(http).toContain("method: 'GET'")
  })

  it('audit_client_bundle_has_no_server_only_code', async () => {
    const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
    for (const marker of [
      'dsh-storage-json',
      'dsh-storage-domain',
      'GitHubCredentialProvider',
      'GITHUB_TOKEN',
      'GitHubWatchProvider',
      'NotificationProjector',
      'WatchTaskRepository',
      'node:fs',
      'node:crypto',
      'API_REMOTE_FORWARDED_EVENTS',
      'Bearer',
      'Authorization:',
    ]) {
      expect(bundle, `client bundle must not contain ${marker}`).not.toContain(marker)
    }
  })
})

// ── helpers ─────────────────────────────────────────────────────────────────

/** Recursively collect every field name of a zod schema (objects + unions). */
function collectFieldNames(schema: unknown, acc: Set<string>): void {
  const anySchema = schema as {
    shape?: Record<string, unknown>
    options?: unknown[]
  }
  if (anySchema.shape !== undefined) {
    for (const key of Object.keys(anySchema.shape)) {
      acc.add(key)
      collectFieldNames(anySchema.shape[key], acc)
    }
  } else if (Array.isArray(anySchema.options)) {
    for (const option of anySchema.options) collectFieldNames(option, acc)
  }
}
