import { afterEach, describe, expect, it, vi } from 'vitest'
import { openStageWatchStore } from '../src/storage'
import { sessionId, turnId, watchEventId, watchTaskId, type WatchEventType } from '../src/model'
import type { WatchTask } from '../src/model/task'
import type { WatchEvent } from '../src/model/event'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import {
  fixedClockAt,
  issueSnapshot,
  makeSession,
  prSnapshot,
  sequentialIdGen,
  suggestionInput,
} from './fixtures'
import {
  NotificationProjectionError,
  formatNotification,
} from '../src/notification/formatter'
import {
  materializeNotification,
  notificationIdForEvent,
  reconcileNotifications,
  reconstructChange,
} from '../src/notification/projector'
import { diff, changeFingerprint } from '../src/watcher/diff'

const openHandles: TestStorageHandle[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
})

async function makeStore() {
  const handle = await createTestStorage()
  openHandles.push(handle)
  const deps = { clock: fixedClockAt('2026-01-02T03:04:05.000Z').clock, idGen: sequentialIdGen('id').idGen }
  const store = await openStageWatchStore(handle.facility, deps)
  return { handle, store, deps }
}

async function makeTask(store: Awaited<ReturnType<typeof makeStore>>['store']) {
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

/** The one-change transition: open → merged (a `state-change`). */
function mergedChange(previous = prSnapshot({ state: 'open', merged: false, draft: false })) {
  return diff(previous, prSnapshot({ state: 'closed', merged: true, draft: false }))[0]!
}

describe('NotificationFormatter', () => {
  it('formats a merged PR', () => {
    const task = { target: { kind: 'github_pull_request' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 } }
    const change = mergedChange()
    const event = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: 'state-change' as WatchEventType,
      dedupeKey: 'task-1:state-change:x',
      previous: change.previous,
      current: change.current,
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    expect(formatNotification(task as WatchTask, event, change)).toBe('litellm PR #37677 已合并。')
  })

  it('formats a closed-unmerged PR', () => {
    const task = { target: { kind: 'github_pull_request' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 } }
    const change = diff(
      prSnapshot({ state: 'open', merged: false, draft: false }),
      prSnapshot({ state: 'closed', merged: false, draft: false }),
    )[0]!
    const event = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: 'state-change' as WatchEventType,
      dedupeKey: 'x',
      previous: change.previous,
      current: change.current,
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    expect(formatNotification(task as WatchTask, event, change)).toBe('litellm PR #37677 已关闭且未合并。')
  })

  it('formats an issue close', () => {
    const task = { target: { kind: 'github_issue' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37269 } }
    const change = diff(
      issueSnapshot({ state: 'open' }),
      issueSnapshot({ state: 'closed' }),
    )[0]!
    const event = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: 'state-change' as WatchEventType,
      dedupeKey: 'x',
      previous: change.previous,
      current: change.current,
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    expect(formatNotification(task as WatchTask, event, change)).toBe('litellm Issue #37269 已关闭。')
  })

  it('formats a review approval', () => {
    const task = { target: { kind: 'github_pull_request' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 } }
    const change = diff(
      prSnapshot({ state: 'open', merged: false, draft: false, reviewState: null }),
      prSnapshot({ state: 'open', merged: false, draft: false, reviewState: 'APPROVED' }),
    )[0]!
    const event = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: 'review-change' as WatchEventType,
      dedupeKey: 'x',
      previous: change.previous,
      current: change.current,
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    expect(formatNotification(task as WatchTask, event, change)).toBe('litellm PR #37677 已获得批准（Approved）。')
  })

  it('formats a CI failure', () => {
    const task = { target: { kind: 'github_pull_request' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 } }
    const change = diff(
      prSnapshot({ state: 'open', merged: false, draft: false, checkState: 'pending' }),
      prSnapshot({ state: 'open', merged: false, draft: false, checkState: 'failure' }),
    )[0]!
    const event = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: 'ci-change' as WatchEventType,
      dedupeKey: 'x',
      previous: change.previous,
      current: change.current,
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    expect(formatNotification(task as WatchTask, event, change)).toBe('litellm PR #37677 的 CI 失败。')
  })

  it('formats a maintainer comment', () => {
    const task = { target: { kind: 'github_pull_request' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 } }
    const change = diff(
      prSnapshot({ state: 'open', merged: false, draft: false, latestRelevantComment: null }),
      prSnapshot({
        state: 'open',
        merged: false,
        draft: false,
        latestRelevantComment: {
          id: 'c-1',
          author: 'owner',
          authorRole: 'maintainer',
          createdAt: '2026-01-02T03:04:06.000Z',
          body: 'please rebase',
        },
      }),
    )[0]!
    const event = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: 'comment' as WatchEventType,
      dedupeKey: 'x',
      previous: change.previous,
      current: change.current,
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    expect(formatNotification(task as WatchTask, event, change)).toBe('litellm PR #37677 有新的维护者评论。')
  })

  it('an unknown or unreconstructable change fails explicit (never a generic message)', () => {
    const task = { target: { kind: 'github_pull_request' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 } }
    const event = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: 'state-change' as WatchEventType,
      dedupeKey: 'x',
      previous: prSnapshot({ state: 'open', merged: false, draft: false }),
      current: prSnapshot({ state: 'closed', merged: true, draft: false }),
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    // A change whose fingerprintInput cannot produce a known sentence (here:
    // an open→open no-op with a fabricated type) must throw.
    expect(() =>
      formatNotification(task as WatchTask, event, {
        type: 'state-change',
        previous: event.previous,
        current: event.current,
        fingerprintInput: { from: 'open', to: 'open' },
      }),
    ).toThrow(NotificationProjectionError)
  })
})

describe('NotificationProjector', () => {
  it('derives a deterministic notification id from the event id', () => {
    expect(notificationIdForEvent('event-1')).toBe(notificationIdForEvent('event-1'))
    expect(notificationIdForEvent('event-1')).toMatch(/^notification:[0-9a-f]{64}$/)
    expect(notificationIdForEvent('event-1')).not.toBe(notificationIdForEvent('event-2'))
  })

  it('materializeNotification persists one durable record per event (createOrGet idempotent)', async () => {
    const { store } = await makeStore()
    const task = await makeTask(store)
    const change = mergedChange()
    const event = await store.events.append({
      taskId: task.id,
      type: change.type,
      dedupeKey: `${task.id}:${change.type}:x`,
      previous: change.previous,
      current: change.current,
    })
    const first = await materializeNotification(store, task, event, change)
    const second = await materializeNotification(store, task, event, change)
    expect(store.notifications.list()).toHaveLength(1)
    expect(second.id).toBe(first.id)
    expect(second.eventId).toBe(event.id)
    expect(second.summary).toBe('litellm PR #37677 已合并。')
    expect(second.originatingSessionId).toBe(task.originatingSessionId)
    expect(second.originatingTurnId).toBe(task.originatingTurnId)
    expect(second.acknowledgedAt).toBeNull()
  })

  it('concurrent materializations of one event converge on a single notification', async () => {
    const { store } = await makeStore()
    const task = await makeTask(store)
    const change = mergedChange()
    const event = await store.events.append({
      taskId: task.id,
      type: change.type,
      dedupeKey: `${task.id}:${change.type}:x`,
      previous: change.previous,
      current: change.current,
    })
    const results = await Promise.all([
      materializeNotification(store, task, event, change),
      materializeNotification(store, task, event, change),
      materializeNotification(store, task, event, change),
    ])
    const records = store.notifications.list()
    expect(records).toHaveLength(1)
    expect(new Set(results.map((n) => n.id)).size).toBe(1)
    expect(results[0]?.id).toBe(records[0]?.id)
  })

  it('concurrent acknowledges are idempotent and keep one server timestamp', async () => {
    const { store } = await makeStore()
    const task = await makeTask(store)
    const change = mergedChange()
    const event = await store.events.append({
      taskId: task.id,
      type: change.type,
      dedupeKey: `${task.id}:${change.type}:x`,
      previous: change.previous,
      current: change.current,
    })
    const notification = await materializeNotification(store, task, event, change)
    const results = await Promise.all([
      store.notifications.acknowledge(notification.id),
      store.notifications.acknowledge(notification.id),
      store.notifications.acknowledge(notification.id),
    ])
    const stamps = new Set(results.map((n) => n.acknowledgedAt))
    expect(stamps.size).toBe(1)
    expect(stamps.has(null)).toBe(false)
    expect(store.notifications.get(notification.id)?.acknowledgedAt).toBe(results[0]?.acknowledgedAt)
  })

  it('reconstructChange recovers the exact change behind a durable event', () => {
    const change = mergedChange()
    const event: WatchEvent = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: change.type,
      dedupeKey: `task-1:${change.type}:x`,
      previous: change.previous,
      current: change.current,
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    // The event's real dedupeKey is built by the coordinator from the
    // fingerprint; reconstructChange compares against it.
    const realKey = `task-1:${change.type}:${changeFingerprint(change)}`
    const recovered = reconstructChange({ ...event, dedupeKey: realKey })
    expect(recovered).toBeDefined()
    expect(recovered?.type).toBe('state-change')
    expect(recovered?.fingerprintInput).toEqual(change.fingerprintInput)
  })

  it('reconstructChange returns undefined when the event cannot be rebuilt', () => {
    const event: WatchEvent = {
      id: watchEventId('event-1'),
      taskId: watchTaskId('task-1'),
      type: 'state-change',
      dedupeKey: 'task-1:state-change:deadbeef',
      previous: prSnapshot({ state: 'open', merged: false, draft: false }),
      current: prSnapshot({ state: 'closed', merged: true, draft: false }),
      createdAt: '2026-01-02T03:04:05.000Z',
    }
    expect(reconstructChange(event)).toBeUndefined()
  })
})

describe('reconcileNotifications', () => {
  it('materializes notifications for historical events (upgrade path)', async () => {
    const { store } = await makeStore()
    const task = await makeTask(store)
    // Simulate a P2.5-era durable event that has no notification yet.
    const change = mergedChange()
    await store.events.append({
      taskId: task.id,
      type: change.type,
      dedupeKey: `${task.id}:${change.type}:${changeFingerprint(change)}`,
      previous: change.previous,
      current: change.current,
    })
    const result = await reconcileNotifications(store)
    expect(result.materialized).toBe(1)
    expect(store.notifications.list()).toHaveLength(1)
    expect(store.notifications.list()[0]?.summary).toBe('litellm PR #37677 已合并。')
  })

  it('disabled-task historical events still reconcile (event is a durable fact)', async () => {
    const { store } = await makeStore()
    const task = await makeTask(store)
    const change = mergedChange()
    await store.events.append({
      taskId: task.id,
      type: change.type,
      dedupeKey: `${task.id}:${change.type}:${changeFingerprint(change)}`,
      previous: change.previous,
      current: change.current,
    })
    await store.tasks.update(task.id, { enabled: false })
    const result = await reconcileNotifications(store)
    expect(result.materialized).toBe(1)
    expect(store.notifications.list()).toHaveLength(1)
  })

  it('deleted-task orphan events are skipped without resurrection', async () => {
    const { store } = await makeStore()
    const task = await makeTask(store)
    const change = mergedChange()
    await store.events.append({
      taskId: task.id,
      type: change.type,
      dedupeKey: `${task.id}:${change.type}:${changeFingerprint(change)}`,
      previous: change.previous,
      current: change.current,
    })
    await store.tasks.delete(task.id)
    const result = await reconcileNotifications(store)
    // The orphan is unreachable (its task is gone): nothing is resurrected.
    expect(result.materialized).toBe(0)
    expect(store.notifications.list()).toHaveLength(0)
  })

  it('restart never duplicates already-materialized notifications', async () => {
    const { store } = await makeStore()
    const task = await makeTask(store)
    const change = mergedChange()
    await store.events.append({
      taskId: task.id,
      type: change.type,
      dedupeKey: `${task.id}:${change.type}:${changeFingerprint(change)}`,
      previous: change.previous,
      current: change.current,
    })
    const first = await reconcileNotifications(store)
    const second = await reconcileNotifications(store)
    expect(first.materialized).toBe(1)
    expect(second.materialized).toBe(0)
    expect(store.notifications.list()).toHaveLength(1)
  })

  it('unreconstructable historical events are skipped with a diagnostic', async () => {
    const { store } = await makeStore()
    const task = await makeTask(store)
    // A corrupted event whose previous/current no longer produce its type.
    await store.events.append({
      taskId: task.id,
      type: 'state-change',
      dedupeKey: `${task.id}:state-change:corrupt`,
      previous: prSnapshot({ state: 'open', merged: false, draft: false }),
      current: prSnapshot({ state: 'open', merged: false, draft: false }),
    })
    const skipped: Array<[string, Record<string, string>]> = []
    const result = await reconcileNotifications(store, (message, fields) => {
      skipped.push([message, fields])
    })
    expect(result.materialized).toBe(0)
    expect(result.skipped).toBe(1)
    expect(skipped.some(([message]) => message.includes('unreconstructable'))).toBe(true)
  })
})
