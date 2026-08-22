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
  /** When set, only targets with this number fail (per-task isolation tests). */
  failForTargetNumber: number | null = null
  async getSnapshot(target: WatchTarget): Promise<WatchSnapshot> {
    this.calls += 1
    if (this.failForTargetNumber !== null && target.number === this.failForTargetNumber) {
      throw this.failure ?? new GitHubServerError(503, 'boom')
    }
    if (this.failure !== null) throw this.failure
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
    suggestionInput({ originatingSessionId: sessionId(String(session.id)), originatingTurnId: turnId('1') }),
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

describe('scheduler registry', () => {
  it('an enabled task arms exactly one timer with the converted interval', async () => {
    const { store, scheduler, fake } = await makeWatcher()
    const task = await createTask(store)
    scheduler.arm(task)
    expect(scheduler.armedCount).toBe(1)
    expect(fake.size).toBe(1)
    expect([...fake.intervals.values()][0]).toBe(60 * 60_000)
  })

  it('duplicate arm remains one timer', async () => {
    const { store, scheduler, fake } = await makeWatcher()
    const task = await createTask(store)
    scheduler.arm(task)
    scheduler.arm(task)
    scheduler.arm(task)
    expect(scheduler.armedCount).toBe(1)
    expect(fake.size).toBe(1)
  })

  it('disable cancels the timer', async () => {
    const { store, scheduler, fake } = await makeWatcher()
    const task = await createTask(store)
    scheduler.arm(task)
    scheduler.cancel(task.id)
    expect(scheduler.armedCount).toBe(0)
    expect(fake.size).toBe(0)
  })

  it('delete cancels the timer', async () => {
    const { store, scheduler } = await makeWatcher()
    const task = await createTask(store)
    scheduler.arm(task)
    scheduler.cancel(task.id)
    expect(scheduler.armedCount).toBe(0)
  })

  it('dispose cancels every timer', async () => {
    const { store, scheduler, fake } = await makeWatcher()
    const a = await createTask(store)
    const b = await createTask(store)
    scheduler.arm(a)
    scheduler.arm(b)
    expect(scheduler.armedCount).toBe(2)
    scheduler.dispose()
    expect(scheduler.armedCount).toBe(0)
    expect(fake.size).toBe(0)
  })

  it('an overlapping tick does not create a parallel provider call', async () => {
    const { store, scheduler, provider, fake } = await makeWatcher()
    const task = await createTask(store)
    scheduler.arm(task)
    await scheduler.flushPendingChecks() // baseline
    const callsBefore = provider.calls
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = provider.getSnapshot.bind(provider)
    provider.getSnapshot = async (t) => {
      if (provider.calls > callsBefore) await gate
      return base(t)
    }
    void fake.fireOnce()
    void fake.fireOnce()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(provider.calls).toBe(callsBefore + 1)
    release()
    await scheduler.flushPendingChecks()
  })

  it('one task error does not stop another task', async () => {
    const { store, scheduler, provider, fake } = await makeWatcher()
    // Distinct targets so the provider can fail per task.
    const badSuggestion = await store.suggestions.create(
      suggestionInput({ target: { kind: 'github_pull_request', repository: { owner: 'BerriAI', repo: 'litellm' }, number: 9999 } }),
    )
    const goodSuggestion = await store.suggestions.create(suggestionInput())
    const bad = await store.tasks.create({
      provider: 'github',
      target: badSuggestion.target,
      conditions: badSuggestion.suggestedConditions,
      intervalMinutes: 60,
      suggestionId: badSuggestion.id,
      originatingSessionId: badSuggestion.originatingSessionId,
      originatingTurnId: badSuggestion.originatingTurnId,
    })
    const good = await store.tasks.create({
      provider: 'github',
      target: goodSuggestion.target,
      conditions: goodSuggestion.suggestedConditions,
      intervalMinutes: 60,
      suggestionId: goodSuggestion.id,
      originatingSessionId: goodSuggestion.originatingSessionId,
      originatingTurnId: goodSuggestion.originatingTurnId,
    })
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false })
    scheduler.arm(bad)
    scheduler.arm(good)
    await scheduler.flushPendingChecks() // baselines (both open)
    // Now the bad task's target fails; the good task's target succeeds.
    provider.failForTargetNumber = 9999
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false })
    await fake.fireAll()
    await scheduler.flushPendingChecks()
    expect(store.events.listByTask(good.id)).toHaveLength(1)
    expect(store.events.listByTask(bad.id)).toHaveLength(0)
    expect(store.tasks.get(bad.id)?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
  })
})

describe('execution — baseline and events', () => {
  it('the first successful poll establishes a baseline WITHOUT an event', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    expect(task.lastSuccessfulSnapshot).toBeNull()
    provider.snapshot = prSnapshot({ state: 'closed', merged: true })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    const after = store.tasks.get(task.id)!
    expect(after.lastSuccessfulSnapshot).toMatchObject({ state: 'closed', merged: true })
    expect(store.events.listByTask(task.id)).toHaveLength(0)
  })

  it('a second unchanged poll creates no event', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: true })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    await scheduler.checkNow(task.id)
    expect(store.events.listByTask(task.id)).toHaveLength(0)
  })

  it('a meaningful change persists the event BEFORE the snapshot advances', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false, reviewState: null, checkState: 'pending' })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false, reviewState: null, checkState: 'success' })
    await scheduler.checkNow(task.id)
    const events = store.events.listByTask(task.id)
    expect(events.map((e) => e.type)).toEqual(['state-change', 'ci-change'])
    expect(events[0]?.previous).toMatchObject({ state: 'open' })
    expect(events[0]?.current).toMatchObject({ merged: true })
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
  })

  it('event dedupe survives a retry after a simulated crash (event durable, snapshot not)', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false })
    await scheduler.checkNow(task.id)
    // Simulate the crash window: snapshot still holds the OLD value.
    await store.tasks.update(task.id, { lastSuccessfulSnapshot: prSnapshot({ state: 'open', merged: false, draft: false }) })
    await scheduler.checkNow(task.id)
    const events = store.events.listByTask(task.id)
    expect(events).toHaveLength(1)
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
  })

  it('a partial multi-event failure does not advance the snapshot; retry completes everything', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    // Baseline: open, draft true, CI pending → current: merged, draft false, CI success
    // yields THREE events: state-change, draft-change, ci-change (frozen priority).
    provider.snapshot = prSnapshot({ state: 'open', merged: false, draft: true, reviewState: null, checkState: 'pending' })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.snapshot = prSnapshot({ state: 'closed', merged: true, draft: false, reviewState: null, checkState: 'success' })
    // Fault injection: the SECOND event append throws (contained by the tick guard).
    const originalAppend = store.events.append.bind(store.events)
    let appended = 0
    store.events.append = async (input) => {
      appended += 1
      if (appended === 2) throw new Error('injected append failure')
      return originalAppend(input)
    }
    await scheduler.checkNow(task.id)
    // First event durable, snapshot NOT advanced.
    const events1 = store.events.listByTask(task.id)
    expect(events1).toHaveLength(1)
    expect(events1[0]?.type).toBe('state-change')
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
    // Retry (no fault): first deduped, second+third persisted, snapshot advances.
    store.events.append = originalAppend
    await scheduler.checkNow(task.id)
    const events = store.events.listByTask(task.id)
    expect(events.map((e) => e.type)).toEqual(['state-change', 'draft-change', 'ci-change'])
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ merged: true, checkState: 'success' })
  })

  it('a provider error retains the previous snapshot and creates no event', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    provider.failure = new GitHubServerError(503, 'boom')
    await scheduler.checkNow(task.id)
    const after = store.tasks.get(task.id)!
    expect(after.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
    expect(store.events.listByTask(task.id)).toHaveLength(0)
  })

  it('a disabled task drops an in-flight result (no event, no advancement)', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = provider.getSnapshot.bind(provider)
    provider.getSnapshot = async (t) => {
      await gate
      return base(t)
    }
    const check = scheduler.checkNow(task.id)
    await new Promise((resolve) => setTimeout(resolve, 10))
    await store.tasks.disable(task.id)
    scheduler.cancel(task.id)
    release()
    await check
    expect(store.events.listByTask(task.id)).toHaveLength(0)
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
  })

  it('a deleted task stays deleted after an in-flight result resolves', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = provider.getSnapshot.bind(provider)
    provider.getSnapshot = async (t) => {
      await gate
      return base(t)
    }
    const check = scheduler.checkNow(task.id)
    await new Promise((resolve) => setTimeout(resolve, 10))
    await store.tasks.delete(task.id)
    scheduler.cancel(task.id)
    release()
    await check
    expect(store.tasks.get(task.id)).toBeUndefined()
    expect(store.events.listByTask(task.id)).toHaveLength(0)
  })

  it('a stale generation result is discarded after re-enable (fresh baseline)', async () => {
    const { store, scheduler, provider } = await makeWatcher()
    const task = await createTask(store)
    provider.snapshot = prSnapshot({ state: 'open', merged: false })
    scheduler.arm(task)
    await scheduler.flushPendingChecks()
    // Generation 1 fetch starts (slow) and will return an OLD snapshot.
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = provider.getSnapshot.bind(provider)
    let slow = 0
    provider.getSnapshot = async (t) => {
      slow += 1
      if (slow === 1) await gate
      return base(t)
    }
    const gen1 = scheduler.checkNow(task.id)
    await new Promise((resolve) => setTimeout(resolve, 10))
    // Disable → re-enable (fresh baseline, NEW generation).
    await store.tasks.disable(task.id)
    scheduler.cancel(task.id)
    // Fresh baseline for generation 2: the snapshot must be set BEFORE arming,
    // because arm() enqueues the initial check synchronously.
    provider.snapshot = prSnapshot({ state: 'closed', merged: true })
    const reEnabled = await store.tasks.update(task.id, { enabled: true, lastSuccessfulSnapshot: null })
    scheduler.arm(reEnabled)
    await scheduler.flushPendingChecks() // generation 2 baseline
    expect(store.tasks.get(task.id)?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
    expect(store.events.listByTask(task.id)).toHaveLength(0)
    // Generation 1 resolves — discarded.
    release()
    await gen1
    const after = store.tasks.get(task.id)!
    expect(after.lastSuccessfulSnapshot).toMatchObject({ merged: true })
    expect(store.events.listByTask(task.id)).toHaveLength(0)
  })
})

