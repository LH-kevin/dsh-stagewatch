import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStageWatchStore, STAGEWATCH_SCHEMA_VERSION, STAGEWATCH_DOMAIN_NAME } from '../src/storage'
import {
  StageWatchConflictError,
  StageWatchNotFoundError,
  StageWatchSchemaVersionError,
  StageWatchStorageError,
  StageWatchValidationError,
} from '../src/errors'
import { sessionId, suggestionId, turnId, watchEventId, watchTaskId, watchSnapshotSchema } from '../src/model'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import {
  fixedClockAt,
  issueSnapshot,
  prEventInput,
  prSnapshot,
  sequentialIdGen,
  suggestionInput,
  taskInput,
} from './fixtures'
import type { Clock } from '../src/clock'
import type { IdGenerator } from '../src/model'

const openHandles: TestStorageHandle[] = []

afterEach(async () => {
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
})

interface OpenDeps {
  clock?: Clock
  idGen?: IdGenerator
}

async function open(root: string, deps: OpenDeps = {}) {
  const handle = await createTestStorage(root)
  openHandles.push(handle)
  const store = await openStageWatchStore(handle.facility, deps)
  return { handle, store }
}

async function freshRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'stagewatch-test-'))
}

function deps() {
  const fixed = fixedClockAt('2026-01-02T03:04:05.000Z')
  return { clock: fixed.clock, advance: fixed.advance, idGen: sequentialIdGen('id').idGen }
}

describe('Suggestion persistence', () => {
  it('creates and reads a suggestion', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    const created = await store.suggestions.create(suggestionInput())
    expect(created.id).toBe('id-0')
    expect(created.createdAt).toBe('2026-01-02T03:04:05.000Z')
    expect(store.suggestions.get(created.id)).toEqual(created)
  })

  it('suggestion survives reopen', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store, handle } = await open(root, d)
    const created = await store.suggestions.create(suggestionInput())
    await store.close()
    await handle.close()
    openHandles.pop()
    const { store: store2 } = await open(root, d)
    expect(store2.suggestions.get(created.id)).toEqual(created)
    expect(store2.suggestions.list()).toHaveLength(1)
  })

  it('saving a suggestion does NOT create a WatchTask (and stays that way after reopen)', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store, handle } = await open(root, d)
    await store.suggestions.create(suggestionInput())
    expect(store.tasks.list()).toHaveLength(0)
    expect(store.tasks.listEnabled()).toHaveLength(0)
    await store.close()
    await handle.close()
    openHandles.pop()
    const { store: store2 } = await open(root, d)
    expect(store2.suggestions.list()).toHaveLength(1)
    expect(store2.tasks.list()).toHaveLength(0)
  })

  it('deletes a suggestion', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    const created = await store.suggestions.create(suggestionInput())
    expect(await store.suggestions.delete(created.id)).toBe(true)
    expect(await store.suggestions.delete(created.id)).toBe(false)
    expect(store.suggestions.get(created.id)).toBeUndefined()
  })

  it('rejects a suggestion with an invalid interval', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    await expect(
      store.suggestions.create(suggestionInput({ suggestedIntervalMinutes: 5 })),
    ).rejects.toThrow(StageWatchValidationError)
  })
})

describe('WatchTask CRUD', () => {
  it('creates a task enabled by default and reads it', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    const created = await store.tasks.create(taskInput())
    expect(created.enabled).toBe(true)
    expect(created.lastCheckedAt).toBeNull()
    expect(created.lastSuccessfulSnapshot).toBeNull()
    expect(store.tasks.get(created.id)).toEqual(created)
  })

  it('updates a task and advances updatedAt', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store } = await open(root, d)
    const created = await store.tasks.create(taskInput())
    d.advance(60_000)
    const updated = await store.tasks.update(created.id, { conditions: [{ category: 'waiting_for_ci' }] })
    expect(updated.conditions).toEqual([{ category: 'waiting_for_ci' }])
    expect(updated.updatedAt).toBe('2026-01-02T03:05:05.000Z')
    expect(updated.createdAt).toBe(created.createdAt)
  })

  it('update of a missing task throws NotFound', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    await expect(store.tasks.update(watchTaskId('nope'), { enabled: false })).rejects.toThrow(
      StageWatchNotFoundError,
    )
  })

  it('disable / enable toggle the durable enabled flag', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    const created = await store.tasks.create(taskInput())
    await store.tasks.disable(created.id)
    expect(store.tasks.get(created.id)?.enabled).toBe(false)
    expect(store.tasks.listEnabled()).toHaveLength(0)
    await store.tasks.enable(created.id)
    expect(store.tasks.get(created.id)?.enabled).toBe(true)
    expect(store.tasks.listEnabled()).toHaveLength(1)
  })

  it('delete removes the task', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    const created = await store.tasks.create(taskInput())
    expect(await store.tasks.delete(created.id)).toBe(true)
    expect(await store.tasks.delete(created.id)).toBe(false)
    expect(store.tasks.get(created.id)).toBeUndefined()
  })

  it('task survives reopen with enabled state and snapshot intact', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store, handle } = await open(root, d)
    const created = await store.tasks.create(taskInput())
    await store.tasks.disable(created.id)
    await store.tasks.update(created.id, {
      lastCheckedAt: '2026-01-02T04:00:00.000Z',
      lastSuccessfulSnapshot: prSnapshot({ state: 'closed', merged: false }),
    })
    await store.close()
    await handle.close()
    openHandles.pop()
    const { store: store2 } = await open(root, d)
    const restored = store2.tasks.get(created.id)
    expect(restored).toBeDefined()
    expect(restored?.enabled).toBe(false)
    expect(restored?.lastCheckedAt).toBe('2026-01-02T04:00:00.000Z')
    expect(restored?.lastSuccessfulSnapshot).toEqual(prSnapshot({ state: 'closed', merged: false }))
    expect(store2.tasks.listEnabled()).toHaveLength(0)
  })

  it('deleted task stays deleted after reopen', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store, handle } = await open(root, d)
    const created = await store.tasks.create(taskInput())
    await store.tasks.delete(created.id)
    await store.close()
    await handle.close()
    openHandles.pop()
    const { store: store2 } = await open(root, d)
    expect(store2.tasks.get(created.id)).toBeUndefined()
    expect(store2.tasks.list()).toHaveLength(0)
  })
})

describe('Idempotency foundation', () => {
  it('rejects a second task for the same suggestionId', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    const sug = suggestionId('sug-a')
    await store.tasks.create(taskInput({ suggestionId: sug }))
    await expect(store.tasks.create(taskInput({ suggestionId: sug }))).rejects.toThrow(
      StageWatchConflictError,
    )
    expect(store.tasks.list()).toHaveLength(1)
  })

  it('does not silently overwrite a duplicate task id', async () => {
    const root = await freshRoot()
    const { store } = await open(root, { idGen: () => 'fixed-id' })
    await store.tasks.create(taskInput({ suggestionId: suggestionId('s-a') }))
    await expect(
      store.tasks.create(taskInput({ suggestionId: suggestionId('s-b') })),
    ).rejects.toThrow(StageWatchConflictError)
    expect(store.tasks.list()).toHaveLength(1)
  })
})

describe('Snapshot persistence', () => {
  it('persists lastSuccessfulSnapshot and it survives reopen', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store, handle } = await open(root, d)
    const created = await store.tasks.create(taskInput())
    const snapshot = prSnapshot({ state: 'open', merged: false, draft: false, reviewState: 'APPROVED' })
    await store.tasks.update(created.id, { lastSuccessfulSnapshot: snapshot })
    expect(store.tasks.get(created.id)?.lastSuccessfulSnapshot).toEqual(snapshot)
    await store.close()
    await handle.close()
    openHandles.pop()
    const { store: store2 } = await open(root, d)
    expect(store2.tasks.get(created.id)?.lastSuccessfulSnapshot).toEqual(snapshot)
  })

  it('round-trips an Issue snapshot through the strict schema', () => {
    const snapshot = issueSnapshot({
      labels: ['agent', 'bug', 'agent'],
      assignees: ['alice', 'bob'],
      linkedPullRequests: [
        { repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677, state: 'open' },
      ],
    })
    expect(watchSnapshotSchema.safeParse(snapshot).success).toBe(true)
  })
})

describe('WatchEvent persistence', () => {
  it('appends and reads an event', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    const event = await store.events.append(prEventInput('state-change', 'dedupe-1'))
    expect(store.events.get(event.id)).toEqual(event)
    expect(store.events.listByTask(event.taskId)).toHaveLength(1)
  })

  it('event survives reopen', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store, handle } = await open(root, d)
    const event = await store.events.append(prEventInput('ci-change', 'dedupe-ci'))
    await store.close()
    await handle.close()
    openHandles.pop()
    const { store: store2 } = await open(root, d)
    expect(store2.events.get(event.id)).toEqual(event)
  })

  it('dedupeKey prevents a duplicate persisted event, also after reopen', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store, handle } = await open(root, d)
    await store.events.append(prEventInput('state-change', 'dedupe-same'))
    await expect(store.events.append(prEventInput('state-change', 'dedupe-same'))).rejects.toThrow(
      StageWatchConflictError,
    )
    expect(store.events.listByTask(watchTaskId('task-1'))).toHaveLength(1)
    await store.close()
    await handle.close()
    openHandles.pop()
    const { store: store2 } = await open(root, d)
    expect(store2.events.existsByDedupeKey('dedupe-same')).toBe(true)
    await expect(store2.events.append(prEventInput('state-change', 'dedupe-same'))).rejects.toThrow(
      StageWatchConflictError,
    )
    expect(store2.events.listByTask(watchTaskId('task-1'))).toHaveLength(1)
  })
})

describe('Notification persistence', () => {
  const notificationInput = (taskId = watchTaskId('task-1')) => ({
    taskId,
    eventId: watchEventId('event-1'),
    summary: 'LiteLLM PR #37677 已关闭且未合并。原阻塞条件可能已经消失。',
    originatingSessionId: sessionId('session-1'),
    originatingTurnId: turnId('turn-1'),
  })

  it('creates, lists unread, and acknowledges', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store } = await open(root, d)
    const created = await store.notifications.create(notificationInput())
    expect(store.notifications.listUnread()).toHaveLength(1)
    d.advance(5000)
    const acknowledged = await store.notifications.acknowledge(created.id)
    expect(acknowledged.acknowledgedAt).toBe('2026-01-02T03:04:10.000Z')
    expect(store.notifications.listUnread()).toHaveLength(0)
    // idempotent acknowledge
    const again = await store.notifications.acknowledge(created.id)
    expect(again.acknowledgedAt).toBe(acknowledged.acknowledgedAt)
  })

  it('acknowledge of a missing notification throws NotFound', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    await expect(store.notifications.acknowledge('missing' as never)).rejects.toThrow(
      StageWatchNotFoundError,
    )
  })

  it('acknowledged state survives reopen', async () => {
    const root = await freshRoot()
    const d = deps()
    const { store, handle } = await open(root, d)
    const created = await store.notifications.create(notificationInput())
    await store.notifications.acknowledge(created.id)
    await store.close()
    await handle.close()
    openHandles.pop()
    const { store: store2 } = await open(root, d)
    const restored = store2.notifications.get(created.id)
    expect(restored?.acknowledgedAt).not.toBeNull()
    expect(store2.notifications.listUnread()).toHaveLength(0)
  })
})

describe('Schema version and corrupt data', () => {
  it('persists the schema version in the unit file', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    await store.suggestions.create(suggestionInput())
    await store.close()
    const raw = JSON.parse(await readFile(join(root, 'stagewatch.json'), 'utf8')) as {
      unit: { name: string; version: number }
      tables: Record<string, unknown>
    }
    expect(raw.unit.name).toBe(STAGEWATCH_DOMAIN_NAME)
    expect(raw.unit.version).toBe(STAGEWATCH_SCHEMA_VERSION)
    expect(Object.keys(raw.tables)).toEqual(['suggestions', 'tasks', 'events', 'notifications'])
  })

  it('fails explicitly on an unsupported schema version', async () => {
    const root = await freshRoot()
    await writeFile(
      join(root, 'stagewatch.json'),
      JSON.stringify({
        unit: { name: STAGEWATCH_DOMAIN_NAME, version: 99 },
        global: null,
        tables: {},
      }),
    )
    const handle = await createTestStorage(root)
    openHandles.push(handle)
    await expect(openStageWatchStore(handle.facility)).rejects.toThrow(
      StageWatchSchemaVersionError,
    )
  })

  it('fails explicitly on a malformed persisted task record', async () => {
    const root = await freshRoot()
    await writeFile(
      join(root, 'stagewatch.json'),
      JSON.stringify({
        unit: { name: STAGEWATCH_DOMAIN_NAME, version: STAGEWATCH_SCHEMA_VERSION },
        global: null,
        tables: { tasks: { t1: { id: 't1' } } },
      }),
    )
    const handle = await createTestStorage(root)
    openHandles.push(handle)
    await expect(openStageWatchStore(handle.facility)).rejects.toThrow(
      StageWatchStorageError,
    )
  })

  it('fails explicitly on malformed JSON medium', async () => {
    const root = await freshRoot()
    await writeFile(join(root, 'stagewatch.json'), 'not json at all')
    const handle = await createTestStorage(root)
    openHandles.push(handle)
    await expect(openStageWatchStore(handle.facility)).rejects.toThrow(
      StageWatchStorageError,
    )
  })
})

describe('Security: credential exclusion', () => {
  it('serialized task and snapshot contain no credential field', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    const created = await store.tasks.create(taskInput())
    await store.tasks.update(created.id, { lastSuccessfulSnapshot: prSnapshot() })
    const record = store.tasks.get(created.id)
    const serialized = JSON.stringify(record)
    const snapshotSerialized = JSON.stringify(record?.lastSuccessfulSnapshot)
    expect(serialized).not.toMatch(/token|credential|secret|password|authorization/i)
    expect(snapshotSerialized).not.toMatch(/token|credential|secret|password|authorization/i)
  })

  it('credential fields are absent from the on-disk unit file', async () => {
    const root = await freshRoot()
    const { store } = await open(root, deps())
    await store.tasks.create(taskInput())
    await store.suggestions.create(suggestionInput())
    await store.close()
    const raw = await readFile(join(root, 'stagewatch.json'), 'utf8')
    expect(raw).not.toMatch(/token|credential|secret|password|authorization/i)
  })
})
