// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ConversationSnapshot } from '@deepseek-ai/dsh-client-runtime/client'
import {
  WatchActionButton,
  findTurnForMessageId,
} from '../src/client'
import type { StagewatchRemoteNamespace } from '../src/remote/typert-client'
import type {
  DeleteWatchTaskResult,
  ListWatchSuggestionsResult,
  WatchTaskListResult,
  WatchTaskResult,
} from '../src/remote/contract'

afterEach(cleanup)

const suggestionView = {
  id: 'sug-1',
  provider: 'github' as const,
  target: { kind: 'github_pull_request' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677 },
  reason: '存在同范围竞争 PR',
  suggestedConditions: [{ category: 'competing_pr' as const }],
  suggestedIntervalMinutes: 60,
  originatingSessionId: 'session-a',
  originatingTurnId: '10',
  createdAt: '2026-01-02T03:04:05.000Z',
}

const taskView = {
  id: 'task-1',
  suggestionId: 'sug-1',
  provider: 'github' as const,
  target: suggestionView.target,
  conditions: suggestionView.suggestedConditions,
  intervalMinutes: 60,
  enabled: true,
  createdAt: '2026-01-02T03:04:05.000Z',
  updatedAt: '2026-01-02T03:04:05.000Z',
  lastCheckedAt: null,
  lastSuccessfulSnapshot: null,
  originatingSessionId: 'session-a',
  originatingTurnId: '10',
}

function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}
function businessOk<T>(value: T): { ok: true; value: T } {
  return ok(value)
}

function snapshotWithNode(messageId: string, turn: number): ConversationSnapshot {
  return {
    sessionId: 'session-a',
    chat: {
      order: ['n1'],
      nodes: { n1: { kind: 'assistant', messageId, turn } },
      locations: { getTurn: () => [], getStep: () => [] },
      timeline: {},
      legacy: {
        nodes: [{ kind: 'assistant', messageId, turn, seq: 1, time: 1, step: 1, blocks: [] }],
        turnTimings: new Map(),
        turnEnds: new Map(),
        partial: null,
        runningCalls: [],
      },
    },
    views: {},
    nodes: [],
    turnTimings: new Map(),
    turnEnds: new Map(),
    partial: null,
    runningCalls: [],
    pending: [],
    queue: [],
    running: false,
  } as unknown as ConversationSnapshot
}

function stubRemote(overrides: Partial<StagewatchRemoteNamespace> = {}): StagewatchRemoteNamespace {
  const base: StagewatchRemoteNamespace = {
    listWatchSuggestions: async () => businessOk<ListWatchSuggestionsResult>(ok([suggestionView])),
    listWatchTasks: async () => businessOk<WatchTaskListResult>(ok([])),
    createWatchTask: async () => businessOk<WatchTaskResult>(ok(taskView)),
    getWatchTask: async () => businessOk<WatchTaskResult>(ok(taskView)),
    enableWatchTask: async () => businessOk<WatchTaskResult>(ok(taskView)),
    disableWatchTask: async () => businessOk<WatchTaskResult>(ok(taskView)),
    deleteWatchTask: async () => businessOk<DeleteWatchTaskResult>(ok({ deleted: true })),
  }
  return { ...base, ...overrides }
}

function renderButton(remote: StagewatchRemoteNamespace, messageId = 'm1', turn = 10) {
  return render(
    <WatchActionButton
      messageId={messageId}
      sessionId="session-a"
      remote={remote}
      useSession={(selector) => selector(snapshotWithNode(messageId, turn))}
    />,
  )
}

describe('WatchActionButton', () => {
  it('renders the watch button for an eligible assistant turn', async () => {
    renderButton(stubRemote())
    await screen.findByText('监控 litellm PR #37677')
  })

  it('renders nothing for an unrelated turn (no suggestions)', async () => {
    const remote = stubRemote({
      listWatchSuggestions: async () => businessOk<ListWatchSuggestionsResult>(ok([])),
    })
    const { container } = renderButton(remote)
    await waitFor(() => expect(container.querySelector('.stagewatch-actions')).toBeNull())
  })

  it('enters the creating state while the create RPC is pending', async () => {
    let resolveCreate: ((value: { ok: true; value: WatchTaskResult }) => void) | undefined
    const remote = stubRemote({
      createWatchTask: () =>
        new Promise<{ ok: true; value: WatchTaskResult }>((resolve) => {
          resolveCreate = resolve
        }),
    })
    renderButton(remote)
    const button = await screen.findByText('监控 litellm PR #37677')
    fireEvent.click(button)
    expect(screen.getByText('正在创建监控…')).toBeDefined()
    const creating = screen.getByText('正在创建监控…') as HTMLButtonElement
    expect(creating.disabled).toBe(true)
    resolveCreate?.(businessOk<WatchTaskResult>(ok(taskView)))
    await screen.findByText('监控中 · litellm PR #37677')
  })

  it('enters the active state after a successful create', async () => {
    renderButton(stubRemote())
    const button = await screen.findByText('监控 litellm PR #37677')
    fireEvent.click(button)
    await screen.findByText('监控中 · litellm PR #37677')
    expect((screen.getByText('监控中 · litellm PR #37677') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a double click cannot create two tasks (creating state disables the button)', async () => {
    let calls = 0
    let resolveCreate: ((value: { ok: true; value: WatchTaskResult }) => void) | undefined
    const remote = stubRemote({
      createWatchTask: () => {
        calls += 1
        return new Promise<{ ok: true; value: WatchTaskResult }>((resolve) => {
          resolveCreate = resolve
        })
      },
    })
    renderButton(remote)
    const button = await screen.findByText('监控 litellm PR #37677')
    fireEvent.click(button)
    fireEvent.click(button)
    expect(calls).toBe(1)
    resolveCreate?.(businessOk<WatchTaskResult>(ok(taskView)))
    await screen.findByText('监控中 · litellm PR #37677')
    expect(calls).toBe(1)
  })

  it('shows the error/retry state when the create RPC fails', async () => {
    const remote = stubRemote({
      createWatchTask: async () =>
        ({
          ok: false,
          error: { code: 'storage-failure', message: 'stagewatch operation failed' },
        }) as never,
    })
    renderButton(remote)
    const button = await screen.findByText('监控 litellm PR #37677')
    fireEvent.click(button)
    await screen.findByText('创建监控失败 · 重试')
    // Failure must NOT switch to active.
    expect(screen.queryByText('监控中 · litellm PR #37677')).toBeNull()
  })

  it('remount/refresh restores the active state from server truth without creating', async () => {
    let createCalls = 0
    const remote = stubRemote({
      listWatchTasks: async () => businessOk<WatchTaskListResult>(ok([taskView])),
      createWatchTask: async () => {
        createCalls += 1
        return businessOk<WatchTaskResult>(ok(taskView))
      },
    })
    const first = renderButton(remote)
    await screen.findByText('监控中 · litellm PR #37677')
    first.unmount()
    cleanup()
    const second = renderButton(remote)
    await screen.findByText('监控中 · litellm PR #37677')
    expect(createCalls).toBe(0)
    second.unmount()
  })

  it('does not call the create RPC during render when a task already exists', async () => {
    let createCalls = 0
    const remote = stubRemote({
      listWatchTasks: async () => businessOk<WatchTaskListResult>(ok([taskView])),
      createWatchTask: async () => {
        createCalls += 1
        return businessOk<WatchTaskResult>(ok(taskView))
      },
    })
    renderButton(remote)
    await screen.findByText('监控中 · litellm PR #37677')
    expect(createCalls).toBe(0)
  })
})

describe('findTurnForMessageId', () => {
  it('resolves the turn of the finalized assistant message from the log-derived nodes', () => {
    const snapshot = snapshotWithNode('m1', 10)
    expect(findTurnForMessageId(snapshot, 'm1')).toBe(10)
    expect(findTurnForMessageId(snapshot, 'unknown')).toBeUndefined()
  })
})
