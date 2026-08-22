import { afterEach, describe, expect, it } from 'vitest'
import { openStageWatchStore } from '../src/storage'
import { StageWatchService } from '../src/service/stagewatch-service'
import { WatchScheduler } from '../src/watcher/watch-scheduler'
import { FakeScheduler } from '../src/watcher/scheduler-port'
import { WatchCheckRunnerImpl } from '../src/watcher/coordinator'
import type { GitHubWatchProvider } from '../src/github/provider'
import { GitHubServerError } from '../src/github/errors'
import type { WatchSnapshot } from '../src/model/snapshot'
import type { WatchTarget } from '../src/model/target'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import { fixedClockAt, prSnapshot, sequentialIdGen, suggestionInput } from './fixtures'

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
  gate: Promise<void> | null = null
  async getSnapshot(_target: WatchTarget): Promise<WatchSnapshot> {
    this.calls += 1
    if (this.gate !== null) await this.gate
    if (this.failure !== null) throw this.failure
    return this.snapshot
  }
}

async function makeHarness() {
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
  const service = new StageWatchService(handle.ctx, store, deps, scheduler)
  return { handle, store, provider, fake, scheduler, service }
}

async function makeSuggestion(store: Awaited<ReturnType<typeof makeHarness>>['store']) {
  return store.suggestions.create(suggestionInput())
}

describe('service ↔ scheduler integration', () => {
  it('createWatchTask arms the task and the RPC does NOT wait for GitHub', async () => {
    const { store, provider, scheduler, service } = await makeHarness()
    const suggestion = await makeSuggestion(store)
    // Gate the provider: if the RPC waited for GitHub, it would hang.
    let release!: () => void
    provider.gate = new Promise<void>((resolve) => {
      release = resolve
    })
    provider.snapshot = prSnapshot({ state: 'open' })
    const started = Date.now()
    const result = await service.createWatchTask({ suggestionId: suggestion.id })
    const elapsed = Date.now() - started
    expect(result.ok).toBe(true)
    expect(scheduler.armedCount).toBe(1)
    // The RPC returned while the gated initial check is still in flight.
    expect(elapsed).toBeLessThan(2000)
    // Release the gate; the background baseline then completes.
    release()
    provider.gate = null
    await scheduler.flushPendingChecks()
    const taskId = (result as { ok: true; value: { id: string } }).value.id
    expect(store.tasks.get(taskId as never)?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
  })

  it('disable cancels the timer; enable re-arms with a fresh baseline', async () => {
    const { store, provider, scheduler, service } = await makeHarness()
    const suggestion = await makeSuggestion(store)
    provider.snapshot = prSnapshot({ state: 'open' })
    const created = await service.createWatchTask({ suggestionId: suggestion.id })
    await scheduler.flushPendingChecks()
    if (!created.ok) return
    const taskId = created.value.id
    expect(scheduler.armedCount).toBe(1)
    // Disable → cancelled.
    const disabled = await service.disableWatchTask({ taskId })
    expect(disabled.ok).toBe(true)
    expect(scheduler.armedCount).toBe(0)
    // Re-enable → fresh baseline (snapshot cleared) + re-armed + initial check.
    provider.snapshot = prSnapshot({ state: 'closed', merged: true })
    const enabled = await service.enableWatchTask({ taskId })
    expect(enabled.ok).toBe(true)
    expect(scheduler.armedCount).toBe(1)
    await scheduler.flushPendingChecks()
    expect(store.tasks.get(taskId as never)?.lastSuccessfulSnapshot).toMatchObject({ merged: true })
    // No events from the re-enable baseline.
    expect(store.events.listByTask(taskId as never)).toHaveLength(0)
  })

  it('delete cancels the timer', async () => {
    const { store, scheduler, service } = await makeHarness()
    const suggestion = await makeSuggestion(store)
    const created = await service.createWatchTask({ suggestionId: suggestion.id })
    await scheduler.flushPendingChecks()
    if (!created.ok) return
    expect(scheduler.armedCount).toBe(1)
    const deleted = await service.deleteWatchTask({ taskId: created.value.id })
    expect(deleted.ok).toBe(true)
    expect(scheduler.armedCount).toBe(0)
    expect(store.tasks.get(created.value.id as never)).toBeUndefined()
  })

  it('a suggestion alone creates no task, no timer, and no provider call', async () => {
    const { store, provider, scheduler, service } = await makeHarness()
    const suggestion = await makeSuggestion(store)
    void service
    expect(store.tasks.list()).toHaveLength(0)
    expect(scheduler.armedCount).toBe(0)
    expect(provider.calls).toBe(0)
    expect(suggestion).toBeDefined()
  })

  it('a provider failure during the initial baseline keeps the task armed for retry', async () => {
    const { store, provider, scheduler, service } = await makeHarness()
    const suggestion = await makeSuggestion(store)
    provider.failure = new GitHubServerError(503, 'boom')
    const created = await service.createWatchTask({ suggestionId: suggestion.id })
    await scheduler.flushPendingChecks()
    if (!created.ok) return
    // Task exists, still enabled and armed; no snapshot, no events.
    expect(scheduler.armedCount).toBe(1)
    expect(store.tasks.get(created.value.id as never)?.lastSuccessfulSnapshot).toBeNull()
    expect(store.events.listByTask(created.value.id as never)).toHaveLength(0)
    // Next tick succeeds and establishes the baseline.
    provider.failure = null
    provider.snapshot = prSnapshot({ state: 'open' })
    await scheduler.checkNow(created.value.id as never)
    expect(store.tasks.get(created.value.id as never)?.lastSuccessfulSnapshot).toMatchObject({ state: 'open' })
  })

  it('startup re-arm restores enabled tasks only (durable truth)', async () => {
    const { store, provider } = await makeHarness()
    const suggestion = await makeSuggestion(store)
    provider.snapshot = prSnapshot({ state: 'open' })
    const created = await store.tasks.create({
      provider: 'github',
      target: suggestion.target,
      conditions: suggestion.suggestedConditions,
      intervalMinutes: 60,
      suggestionId: suggestion.id,
      originatingSessionId: suggestion.originatingSessionId,
      originatingTurnId: suggestion.originatingTurnId,
    })
    // Second task from a DIFFERENT suggestion (one-task-per-suggestion rule).
    const otherSuggestion = await makeSuggestion(store)
    const disabled = await store.tasks.create({
      provider: 'github',
      target: otherSuggestion.target,
      conditions: otherSuggestion.suggestedConditions,
      intervalMinutes: 60,
      suggestionId: otherSuggestion.id,
      originatingSessionId: otherSuggestion.originatingSessionId,
      originatingTurnId: otherSuggestion.originatingTurnId,
    })
    await store.tasks.disable(disabled.id)
    // Simulate a fresh scheduler instance over the same durable store.
    const fake2 = new FakeScheduler()
    // eslint-disable-next-line prefer-const -- circular capture
    let scheduler2!: WatchScheduler
    const coordinator2 = new WatchCheckRunnerImpl({
      store,
      provider,
      clock: fixedClockAt('2026-01-02T03:04:05.000Z').clock,
      idGen: sequentialIdGen('id').idGen,
      isStale: (taskId, generation) => scheduler2.generation(taskId) !== generation,
    })
    scheduler2 = new WatchScheduler(fake2, coordinator2)
    for (const task of store.tasks.listEnabled()) scheduler2.arm(task)
    await scheduler2.flushPendingChecks()
    expect(scheduler2.armedCount).toBe(1)
    expect(fake2.size).toBe(1)
    expect(store.tasks.get(created.id)?.enabled).toBe(true)
    // The disabled task is NOT armed and stays disabled.
    expect(store.tasks.get(disabled.id)?.enabled).toBe(false)
  })
})


