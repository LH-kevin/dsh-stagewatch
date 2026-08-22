// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ConversationSnapshot } from '@deepseek-ai/dsh-client-runtime/client'
import {
  NotificationBell,
  WatchActionButton,
  findTurnForMessageId,
} from '../src/client'
import type { StagewatchRemoteNamespace } from '../src/remote/typert-client'
import type {
  DeleteWatchTaskResult,
  ListWatchSuggestionsResult,
  NotificationListResult,
  NotificationResult,
  UnreadNotificationCountResult,
  WatchTaskListResult,
  WatchTaskResult,
} from '../src/remote/contract'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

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
    listNotifications: async () => businessOk<NotificationListResult>(ok([])),
    getUnreadNotificationCount: async () =>
      businessOk<UnreadNotificationCountResult>(ok({ count: 0 })),
    acknowledgeNotification: async () =>
      businessOk<NotificationResult>(
        ok({
          id: 'notification-x',
          taskId: 'task-1',
          eventId: 'event-1',
          summary: 'litellm PR #37677 已合并。',
          createdAt: '2026-01-02T03:04:05.000Z',
          acknowledgedAt: null,
          originatingSessionId: 'session-a',
          originatingTurnId: '10',
        }),
      ),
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

// ── NotificationBell (P2.6) ─────────────────────────────────────────────────

const unreadNotification = {
  id: 'notification-1',
  taskId: 'task-1',
  eventId: 'event-1',
  summary: 'litellm PR #37677 已合并。',
  createdAt: '2026-01-02T03:04:05.000Z',
  acknowledgedAt: null,
  originatingSessionId: 'session-a',
  originatingTurnId: '10',
}

function renderBell(remote: StagewatchRemoteNamespace, sessionId = 'session-a') {
  return render(<NotificationBell sessionId={sessionId} remote={remote} />)
}

function unreadRemote(overrides: Partial<StagewatchRemoteNamespace> = {}): StagewatchRemoteNamespace {
  return stubRemote({
    getUnreadNotificationCount: async () =>
      businessOk<UnreadNotificationCountResult>(ok({ count: 1 })),
    listNotifications: async () => businessOk<NotificationListResult>(ok([unreadNotification])),
    ...overrides,
  })
}

describe('NotificationBell', () => {
  it('renders nothing before any notification exists', async () => {
    const { container } = renderBell(stubRemote()) // count 0, empty list
    await waitFor(() => expect(container.querySelector('.stagewatch-notifications')).toBeNull())
  })

  it('renders the unread badge and lists notifications on open', async () => {
    renderBell(unreadRemote())
    const trigger = await screen.findByText('通知 · 1')
    fireEvent.click(trigger)
    await screen.findByText('litellm PR #37677 已合并。')
  })

  it('opening the panel never acknowledges; only the explicit click does', async () => {
    let ackCalls = 0
    const remote = unreadRemote({
      acknowledgeNotification: async (request) => {
        ackCalls += 1
        return businessOk<NotificationResult>(
          ok({ ...unreadNotification, id: request.notificationId, acknowledgedAt: '2026-01-02T03:04:06.000Z' }),
        )
      },
    })
    renderBell(remote)
    const trigger = await screen.findByText('通知 · 1')
    fireEvent.click(trigger)
    await screen.findByText('litellm PR #37677 已合并。')
    expect(ackCalls).toBe(0) // render/open did NOT acknowledge
    fireEvent.click(screen.getByText('标记已读'))
    await waitFor(() => expect(ackCalls).toBe(1))
    // Item acknowledged: no more acknowledge affordance, badge cleared.
    expect(screen.queryByText('标记已读')).toBeNull()
    expect(screen.getByText('通知')).toBeDefined()
  })

  it('an acknowledge failure keeps the item unread and offers retry', async () => {
    const remote = unreadRemote({
      acknowledgeNotification: async () =>
        ({
          ok: false,
          error: { code: 'storage-failure', message: 'stagewatch operation failed' },
        }) as never,
    })
    renderBell(remote)
    const trigger = await screen.findByText('通知 · 1')
    fireEvent.click(trigger)
    await screen.findByText('litellm PR #37677 已合并。')
    fireEvent.click(screen.getByText('标记已读'))
    await screen.findByText('标记失败 · 重试')
    expect(screen.getByText('通知 · 1')).toBeDefined() // still unread
  })

  it('notification_ui_uses_polling_not_custom_forwarded_events', async () => {
    vi.useFakeTimers()
    let countCalls = 0
    const remote = stubRemote({
      getUnreadNotificationCount: async () => {
        countCalls += 1
        return businessOk<UnreadNotificationCountResult>(ok({ count: 1 }))
      },
      listNotifications: async () => businessOk<NotificationListResult>(ok([unreadNotification])),
    })
    renderBell(remote)
    await act(async () => {}) // flush the immediate mount poll
    expect(countCalls).toBe(1)
    expect(screen.getByText('通知 · 1')).toBeDefined()
    // The badge changes ONLY via the 10s polling loop — no pushed events.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(countCalls).toBe(2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(countCalls).toBe(3)
  })

  it('a poll failure retains the last-known-good state (never zeroes the badge)', async () => {
    vi.useFakeTimers()
    let fail = false
    const remote = stubRemote({
      getUnreadNotificationCount: async () => {
        if (fail) {
          return { ok: false, error: { code: 'transport', message: 'down', details: {} } } as never
        }
        return businessOk<UnreadNotificationCountResult>(ok({ count: 1 }))
      },
      listNotifications: async () => businessOk<NotificationListResult>(ok([unreadNotification])),
    })
    renderBell(remote)
    await act(async () => {})
    expect(screen.getByText('通知 · 1')).toBeDefined()
    fail = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(screen.getByText('通知 · 1')).toBeDefined() // retained, not zeroed
  })

  it('unmount clears the polling timer', async () => {
    vi.useFakeTimers()
    let countCalls = 0
    const remote = stubRemote({
      getUnreadNotificationCount: async () => {
        countCalls += 1
        return businessOk<UnreadNotificationCountResult>(ok({ count: 1 }))
      },
      listNotifications: async () => businessOk<NotificationListResult>(ok([unreadNotification])),
    })
    const view = renderBell(remote)
    await act(async () => {})
    expect(countCalls).toBe(1)
    view.unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(countCalls).toBe(1) // no polls after unmount
  })
})
