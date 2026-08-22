import { afterEach, describe, expect, it } from 'vitest'
import { openStageWatchStore } from '../src/storage'
import { StageWatchService } from '../src/service/stagewatch-service'
import { sessionId, turnId, watchTaskId } from '../src/model'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import { fixedClockAt, sequentialIdGen, suggestionInput } from './fixtures'

const openHandles: TestStorageHandle[] = []

afterEach(async () => {
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
})

async function makeService() {
  const handle = await createTestStorage()
  openHandles.push(handle)
  const deps = { clock: fixedClockAt('2026-01-02T03:04:05.000Z').clock, idGen: sequentialIdGen('id').idGen }
  const store = await openStageWatchStore(handle.facility, deps)
  const service = new StageWatchService(handle.ctx, store, deps)
  return { handle, store, service }
}

describe('StageWatch RPC — createWatchTask', () => {
  it('requires an existing suggestion', async () => {
    const { service } = await makeService()
    const result = await service.createWatchTask({ suggestionId: 'nope' })
    expect(result).toMatchObject({ ok: false, error: { code: 'suggestion-not-found' } })
  })

  it('click path creates a task from the persisted suggestion', async () => {
    const { store, service } = await makeService()
    const suggestion = await store.suggestions.create(suggestionInput())
    const result = await service.createWatchTask({ suggestionId: suggestion.id })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.target).toEqual(suggestion.target)
    expect(result.value.suggestionId).toBe(suggestion.id)
    expect(result.value.enabled).toBe(true)
    expect(result.value.intervalMinutes).toBe(60)
    expect(result.value.originatingSessionId).toBe(suggestion.originatingSessionId)
    expect(result.value.originatingTurnId).toBe(suggestion.originatingTurnId)
    expect(store.tasks.list()).toHaveLength(1)
  })

  it('derives the target from the persisted suggestion — client cannot override', async () => {
    const { store, service } = await makeService()
    const suggestion = await store.suggestions.create(suggestionInput())
    // The RPC request only carries suggestionId; an extra target is rejected.
    const result = await service.createWatchTask({
      suggestionId: suggestion.id,
      target: { kind: 'github_issue', repository: { owner: 'evil', repo: 'x' }, number: 1 },
    } as never)
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-request' } })
    const ok = await service.createWatchTask({ suggestionId: suggestion.id })
    expect(ok.ok && ok.value.target).toEqual(suggestion.target)
  })

  it('client cannot override session/turn origin', async () => {
    const { store, service } = await makeService()
    const suggestion = await store.suggestions.create(suggestionInput())
    const result = await service.createWatchTask({
      suggestionId: suggestion.id,
      originatingSessionId: 'forged',
    } as never)
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-request' } })
  })

  it('a second create returns the same task (sequential idempotency)', async () => {
    const { store, service } = await makeService()
    const suggestion = await store.suggestions.create(suggestionInput())
    const first = await service.createWatchTask({ suggestionId: suggestion.id })
    const second = await service.createWatchTask({ suggestionId: suggestion.id })
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(second.value.id).toBe(first.value.id)
    expect(store.tasks.list()).toHaveLength(1)
  })

  it('concurrent creates produce exactly one task with the same logical id', async () => {
    const { store, service } = await makeService()
    const suggestion = await store.suggestions.create(suggestionInput())
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => service.createWatchTask({ suggestionId: suggestion.id })),
    )
    const tasks = store.tasks.list()
    expect(tasks).toHaveLength(1)
    const ids = new Set(
      results
        .filter((r): r is Extract<typeof r, { ok: true }> => r.ok)
        .map((r) => r.value.id),
    )
    expect(ids.size).toBe(1)
    expect(ids.has(tasks[0]!.id)).toBe(true)
  })
})

describe('StageWatch RPC — task management', () => {
  it('list/get reflect persistent state', async () => {
    const { store, service } = await makeService()
    const suggestion = await store.suggestions.create(suggestionInput())
    const created = await service.createWatchTask({ suggestionId: suggestion.id })
    if (!created.ok) return
    const listed = await service.listWatchTasks({})
    expect(listed.ok && listed.value.map((t) => t.id)).toContain(created.value.id)
    const got = await service.getWatchTask({ taskId: created.value.id })
    expect(got.ok && got.value.id).toBe(created.value.id)
    const missing = await service.getWatchTask({ taskId: 'missing' })
    expect(missing).toMatchObject({ ok: false, error: { code: 'task-not-found' } })
  })

  it('listWatchTasks filters by originating session', async () => {
    const { store, service } = await makeService()
    const a = await store.suggestions.create(
      suggestionInput({ originatingSessionId: sessionId('session-a') }),
    )
    await service.createWatchTask({ suggestionId: a.id })
    const b = await store.suggestions.create(
      suggestionInput({ originatingSessionId: sessionId('session-b') }),
    )
    await service.createWatchTask({ suggestionId: b.id })
    const forA = await service.listWatchTasks({ sessionId: 'session-a' })
    expect(forA.ok && forA.value).toHaveLength(1)
    const all = await service.listWatchTasks({})
    expect(all.ok && all.value).toHaveLength(2)
  })

  it('disable / enable / delete work through the RPC', async () => {
    const { store, service } = await makeService()
    const suggestion = await store.suggestions.create(suggestionInput())
    const created = await service.createWatchTask({ suggestionId: suggestion.id })
    if (!created.ok) return
    const disabled = await service.disableWatchTask({ taskId: created.value.id })
    expect(disabled.ok && disabled.value.enabled).toBe(false)
    const enabled = await service.enableWatchTask({ taskId: created.value.id })
    expect(enabled.ok && enabled.value.enabled).toBe(true)
    const deleted = await service.deleteWatchTask({ taskId: created.value.id })
    expect(deleted.ok && deleted.value.deleted).toBe(true)
    expect(store.tasks.get(watchTaskId(created.value.id))).toBeUndefined()
  })

  it('malformed ids are rejected', async () => {
    const { service } = await makeService()
    expect(await service.createWatchTask({ suggestionId: '' })).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    })
    expect(await service.getWatchTask({ taskId: 42 } as never)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    })
  })

  it('storage failure surfaces safely (no raw exception leaks)', async () => {
    const { handle, store, service } = await makeService()
    // Close the store behind the service: operations now fail with a mapped error.
    await store.close()
    const result = await service.listWatchSuggestions({ sessionId: 's', turn: '1' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('storage-failure')
      expect(result.error.message).not.toMatch(/undefined|TypeError/i)
    }
    void handle
  })
})

describe('StageWatch RPC — suggestion query', () => {
  it('listWatchSuggestions filters by session and turn', async () => {
    const { store, service } = await makeService()
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: sessionId('session-a'), originatingTurnId: turnId('10') }),
    )
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: sessionId('session-a'), originatingTurnId: turnId('11') }),
    )
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: sessionId('session-b'), originatingTurnId: turnId('10') }),
    )
    const turn10 = await service.listWatchSuggestions({ sessionId: 'session-a', turn: '10' })
    expect(turn10.ok && turn10.value).toHaveLength(1)
    const turn9 = await service.listWatchSuggestions({ sessionId: 'session-a', turn: '9' })
    expect(turn9.ok && turn9.value).toHaveLength(0)
  })

  it('rejects a malformed turn in the request', async () => {
    const { service } = await makeService()
    const result = await service.listWatchSuggestions({ sessionId: 's', turn: 'abc' })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-request' } })
  })
})

