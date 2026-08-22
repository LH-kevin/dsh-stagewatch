import { afterEach, describe, expect, it } from 'vitest'
import { openStageWatchStore } from '../src/storage'
import { StageWatchService } from '../src/service/stagewatch-service'
import { notificationId, sessionId, turnId, watchEventId, watchTaskId } from '../src/model'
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
  const clock = fixedClockAt('2026-01-02T03:04:05.000Z')
  const deps = { clock: clock.clock, idGen: sequentialIdGen('id').idGen }
  const store = await openStageWatchStore(handle.facility, deps)
  const service = new StageWatchService(handle.ctx, store, deps)
  return { handle, store, service, clock }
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

describe('StageWatch RPC — notifications (P2.6)', () => {
  async function seedNotification(
    store: Awaited<ReturnType<typeof makeService>>['store'],
    summary: string,
  ) {
    // id embeds summary length so ids are distinct; createdAt comes from the
    // store's (advancing) clock.
    const id = notificationId(`notification-${summary.length}-${summary.charCodeAt(0)}`)
    return store.notifications.createOrGet(id, {
      taskId: watchTaskId('task-1'),
      eventId: watchEventId(`event-${summary.length}-${summary.charCodeAt(0)}`),
      summary,
      originatingSessionId: sessionId('session-a'),
      originatingTurnId: turnId('10'),
    })
  }

  it('listNotifications returns newest-first with a default page size', async () => {
    const { store, service, clock } = await makeService()
    await seedNotification(store, 'litellm PR #37677 已合并。')
    clock.advance(60_000)
    await seedNotification(store, 'litellm PR #37677 已关闭且未合并。')
    const result = await service.listNotifications({})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.map((n) => n.summary)).toEqual([
      'litellm PR #37677 已关闭且未合并。',
      'litellm PR #37677 已合并。',
    ])
  })

  it('listNotifications honors limit (1..100)', async () => {
    const { store, service, clock } = await makeService()
    await seedNotification(store, 'a')
    clock.advance(60_000)
    await seedNotification(store, 'b')
    clock.advance(60_000)
    await seedNotification(store, 'c')
    const limited = await service.listNotifications({ limit: 2 })
    expect(limited.ok && limited.value).toHaveLength(2)
    expect(limited.ok && limited.value[0]?.summary).toBe('c')
    const bad = await service.listNotifications({ limit: 0 })
    expect(bad).toMatchObject({ ok: false, error: { code: 'invalid-request' } })
    const bad2 = await service.listNotifications({ limit: 101 })
    expect(bad2).toMatchObject({ ok: false, error: { code: 'invalid-request' } })
  })

  it('getUnreadNotificationCount is server-authoritative over all durable records', async () => {
    const { store, service } = await makeService()
    await seedNotification(store, 'one')
    const second = await seedNotification(store, 'two')
    await store.notifications.acknowledge(second.id)
    const result = await service.getUnreadNotificationCount({})
    expect(result.ok && result.value.count).toBe(1)
  })

  it('acknowledgeNotification is idempotent and stamps the server Clock', async () => {
    const { store, service } = await makeService()
    const notification = await seedNotification(store, 'one')
    const first = await service.acknowledgeNotification({ notificationId: notification.id })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.value.acknowledgedAt).toBe('2026-01-02T03:04:05.000Z') // fixed server Clock
    const second = await service.acknowledgeNotification({ notificationId: notification.id })
    expect(second.ok && second.value.acknowledgedAt).toBe(first.value.acknowledgedAt)
  })

  it('acknowledge rejects an unknown id with the closed notification-not-found code', async () => {
    const { service } = await makeService()
    const result = await service.acknowledgeNotification({ notificationId: 'nope' })
    expect(result).toMatchObject({ ok: false, error: { code: 'notification-not-found' } })
  })

  it('the client cannot forge summary/timestamps on acknowledge (strict request)', async () => {
    const { store, service } = await makeService()
    const notification = await seedNotification(store, 'one')
    const forged = await service.acknowledgeNotification({
      notificationId: notification.id,
      summary: 'forged',
      acknowledgedAt: '1970-01-01T00:00:00.000Z',
      originatingSessionId: 'evil',
    } as never)
    expect(forged).toMatchObject({ ok: false, error: { code: 'invalid-request' } })
  })
})

