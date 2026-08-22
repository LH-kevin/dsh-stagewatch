import { afterEach, describe, expect, it } from 'vitest'
import { openStageWatchStore } from '../src/storage'
import { WatchScheduler } from '../src/watcher/watch-scheduler'
import { FakeScheduler } from '../src/watcher/scheduler-port'
import { WatchCheckRunnerImpl } from '../src/watcher/coordinator'
import type { GitHubWatchProvider } from '../src/github/provider'
import { GitHubServerError } from '../src/github/errors'
import type { WatchSnapshot } from '../src/model/snapshot'
import type { WatchTarget } from '../src/model/target'
import { sessionId, turnId } from '../src/model'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import { fixedClockAt, makeSession, prSnapshot, sequentialIdGen, suggestionInput } from './fixtures'
import { NotificationProjectionError } from '../src/notification/formatter'
import { notificationIdForEvent } from '../src/notification/projector'

const openHandles: TestStorageHandle[] = []

afterEach(async () => {
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
})

class StubProvider implements GitHubWatchProvider {
  calls = 0
  snapshot: WatchSnapshot = prSnapshot()
  failure: Error | null = null
  async getSnapshot(target: WatchTarget): Promise<WatchSnapshot> {
    this.calls += 1
    if (this.failure !== null) throw this.failure
    void target
    return this.snapshot
  }
}

interface Watcher {
  handle: TestStorageHandle
  store: Awaited<ReturnType<typeof openStageWatchStore>>
  provider: StubProvider
  fake: FakeScheduler
  scheduler: WatchScheduler
}

async function makeWatcher(): Promise<Watcher> {
  const handle = await createTestStorage()
  openHandles.push(handle)
  const deps = { clock: fixedClockAt('2026-01-02T03:04:05.000Z').clock, idGen: sequentialIdGen('id').idGen }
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
  return { handle, store, provider, fake, scheduler }
}

async function createTask(store: Watcher['store']) {
  const session = makeSession()
  const suggestion = await store.suggestions.create(
    suggestionInput({
      originatingSessionId: sessionId(String(session.id)),
      originatingTurnId: turnId('1'),
    }),
  )
  return store.tasks.create({
    provider: 'github',
    target: suggestion.target,
    conditions: suggestion.suggestedConditions,
    intervalMinutes: 60,
    suggestionId: suggestion.id,
    originatingSessionId: suggestion.originatingSessionId,
    originatingTurnId: suggestion.originatingTurnId,
  })
}

describe('notification commit ordering (P2.6)', () => {
  it('initial_baseline_never_creates_notification', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
    expect(store.events.listByTask(task.id)).toHaveLength(0)
    expect(store.notifications.list()).toHaveLength(0)
  })

  it('github_failure_never_creates_notification', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.failure = new GitHubServerError(503, 'boom')
    await scheduler.checkNow(task.id)
    expect(store.events.listByTask(task.id)).toHaveLength(0)
    expect(store.notifications.list()).toHaveLength(0)
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
  })

  it('a change materializes the notification BEFORE the snapshot advances', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false })
    await scheduler.checkNow(task.id)
    const events = store.events.listByTask(task.id)
    const notifications = store.notifications.list()
    expect(events).toHaveLength(1)
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.eventId).toBe(events[0]?.id)
    expect(notifications[0]?.summary).toBe('litellm PR #37677 已合并。')
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
  })

  it('a notification failure blocks the snapshot advance; retry converges', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false })
    // Fault injection: the projection throws (contained by the tick guard).
    const originalCreate = store.notifications.createOrGet.bind(store.notifications)
    let projected = 0
    store.notifications.createOrGet = async (id, input) => {
      projected += 1
      if (projected === 1) throw new NotificationProjectionError('injected')
      return originalCreate(id, input)
    }
    await scheduler.checkNow(task.id)
    // Event durable, notification NOT durable, snapshot NOT advanced.
    const events1 = store.events.listByTask(task.id)
    expect(events1).toHaveLength(1)
    expect(store.notifications.list()).toHaveLength(0)
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
    // Retry (no fault): the durable event is reused (getByDedupeKey), the
    // notification materializes, and only then does the snapshot advance.
    store.notifications.createOrGet = originalCreate
    await scheduler.checkNow(task.id)
    expect(store.events.listByTask(task.id)).toHaveLength(1)
    expect(store.notifications.list()).toHaveLength(1)
    expect(store.notifications.list()[0]?.eventId).toBe(events1[0]?.id)
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
  })

  it('crash after notification: retry converges without duplicates', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false })
    await scheduler.checkNow(task.id)
    // Simulate the crash window: snapshot holds the OLD value again.
    await store.tasks.update(task.id, {
      lastSuccessfulSnapshot: prSnapshot({ state: 'open', merged: false, draft: false }),
    })
    await scheduler.checkNow(task.id)
    expect(store.events.listByTask(task.id)).toHaveLength(1)
    expect(store.notifications.list()).toHaveLength(1)
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
  })

  it('multiple changes produce one notification per event', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: true, reviewState: null, checkState: 'pending' })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false, reviewState: null, checkState: 'success' })
    await scheduler.checkNow(task.id)
    const events = store.events.listByTask(task.id)
    const notifications = store.notifications.list()
    expect(events.map((e) => e.type)).toEqual(['state-change', 'draft-change', 'ci-change'])
    expect(notifications).toHaveLength(3)
    // One-to-one event→notification binding (deterministic ids).
    const eventIds = new Set(events.map((e) => e.id))
    expect(new Set(notifications.map((n) => n.eventId))).toEqual(eventIds)
    expect(new Set(notifications.map((n) => n.id))).toEqual(
      new Set(events.map((e) => notificationIdForEvent(e.id))),
    )
  })

  it('a second unchanged poll creates no event and no notification', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    await scheduler.checkNow(task.id)
    expect(store.events.listByTask(task.id)).toHaveLength(0)
    expect(store.notifications.list()).toHaveLength(0)
  })
})
