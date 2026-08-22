import { useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
// Loads the conversation SlotMap augmentation (assistant-actions declaration).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ConversationSnapshot } from '@deepseek-ai/dsh-client-runtime/client'
import { STAGEWATCH_REMOTE, type StagewatchRemoteNamespace } from './remote/typert-client.js'
import type {
  ListWatchSuggestionsResult,
  NotificationResult,
  WatchNotificationView,
  WatchSuggestionView,
  WatchTaskListResult,
  WatchTaskResult,
  WatchTaskView,
} from './remote/contract.js'

/**
 * dsh-stagewatch — browser half (P2.3 + P2.6).
 *
 * Contributions:
 *   1. `ctx.remote.$mount(STAGEWATCH_REMOTE)` — self-mounted StageWatch RPC
 *      namespace (`ctx.remote.stagewatch`), no api-remotes assembly change.
 *   2. `conversation.chat.assistant-actions` entry (`stagewatch`, order 20):
 *      for each finalized assistant message of a turn, renders one action per
 *      unconsumed WatchSuggestion bound to THAT turn (durable
 *      sessionId + turn identity, never a latest-message heuristic).
 *   3. `conversation.session.header.actions` entry
 *      (`stagewatch-notifications`, order 20): the persistent notification
 *      bell — unread badge + list + explicit acknowledge, fed ONLY by
 *      client polling (Constraint B: no custom forwarded events).
 *
 * Consent invariant: rendering performs no RPC mutations; the ONLY mutation
 * is the user's explicit click → `createWatchTask({suggestionId})` or
 * `acknowledgeNotification({notificationId})`. Opening the notification
 * panel never acknowledges anything.
 */

export const inject = ['slots', 'remote'] as const

interface WatchActionButtonProps {
  messageId: string
  sessionId: string
  remote: StagewatchRemoteNamespace | undefined
  useSession: <T>(selector: (snapshot: ConversationSnapshot) => T) => T
}

interface SuggestionRow {
  suggestion: WatchSuggestionView
  task: WatchTaskView | null
}

type RowState = 'available' | 'creating' | 'active' | 'error'

function targetLabel(suggestion: WatchSuggestionView): string {
  const t = suggestion.target
  return `${t.repository.repo} ${t.kind === 'github_pull_request' ? 'PR' : 'Issue'} #${t.number}`
}

/**
 * Resolve the durable turn number of one finalized assistant message from the
 * assembled conversation. The turn comes from the session log via the node
 * location — never from a heuristic like "latest message".
 */
export function findTurnForMessageId(
  snapshot: ConversationSnapshot,
  messageId: string,
): number | undefined {
  for (const node of snapshot.chat.legacy.nodes) {
    if (node.kind === 'assistant' && node.messageId === messageId) return node.turn
  }
  return undefined
}

/** One explicit-consent action row (button state machine per suggestion). */
export function WatchActionButton({
  messageId,
  sessionId,
  remote,
  useSession,
}: WatchActionButtonProps) {
  // Durable turn identity from the assembled conversation (derived from the
  // session log — never user input, never a heuristic).
  const turn = useSession((snapshot) => findTurnForMessageId(snapshot, messageId))

  const [rows, setRows] = useState<SuggestionRow[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [failedId, setFailedId] = useState<string | null>(null)

  // Data load only — zero mutation side effects on render/mount.
  useEffect(() => {
    if (remote === undefined || turn === undefined) {
      setRows([])
      return
    }
    const api = remote
    let alive = true
    setLoadError(false)
    Promise.all([
      api.listWatchSuggestions({ sessionId, turn: String(turn) }),
      api.listWatchTasks({ sessionId }),
    ])
      .then(
        (
          [suggestionsCarried, tasksCarried]: [
            RemoteResult<ListWatchSuggestionsResult>,
            RemoteResult<WatchTaskListResult>,
          ],
        ) => {
          if (!alive) return
          // Outer envelope: transport failures.
          if (suggestionsCarried.ok === false || tasksCarried.ok === false) {
            setLoadError(true)
            setRows([])
            return
          }
          // Inner envelope: StageWatch business results.
          const suggestions = suggestionsCarried.value
          const tasks = tasksCarried.value
          if (suggestions.ok === false || tasks.ok === false) {
            setLoadError(true)
            setRows([])
            return
          }
          const taskBySuggestion = new Map(
            tasks.value.map((task) => [task.suggestionId, task] as const),
          )
          setRows(
            suggestions.value.map((suggestion) => ({
              suggestion,
              task: taskBySuggestion.get(suggestion.id) ?? null,
            })),
          )
        },
      )
      .catch(() => {
        if (alive) {
          setLoadError(true)
          setRows([])
        }
      })
    return () => {
      alive = false
    }
  }, [remote, sessionId, turn])

  if (loadError || rows === null || rows.length === 0) return null

  const onCreate = (row: SuggestionRow) => {
    if (remote === undefined) return
    setPendingId(row.suggestion.id)
    setFailedId(null)
    remote
      .createWatchTask({ suggestionId: row.suggestion.id })
      .then((carried: RemoteResult<WatchTaskResult>) => {
        if (carried.ok === false) {
          setPendingId(null)
          setFailedId(row.suggestion.id)
          return
        }
        const business = carried.value
        if (business.ok === false) {
          setPendingId(null)
          setFailedId(row.suggestion.id)
          return
        }
        setPendingId(null)
        setRows((current) =>
          current === null
            ? current
            : current.map((r) =>
                r.suggestion.id === row.suggestion.id
                  ? { ...r, task: business.value }
                  : r,
              ),
        )
      })
      .catch(() => {
        setPendingId(null)
        setFailedId(row.suggestion.id)
      })
  }

  return (
    <span className="stagewatch-actions">
      {rows.map((row) => {
        const state: RowState =
          row.task !== null
            ? 'active'
            : pendingId === row.suggestion.id
              ? 'creating'
              : failedId === row.suggestion.id
                ? 'error'
                : 'available'
        const copy =
          state === 'creating'
            ? '正在创建监控…'
            : state === 'active'
              ? `监控中 · ${targetLabel(row.suggestion)}`
              : state === 'error'
                ? '创建监控失败 · 重试'
                : `监控 ${targetLabel(row.suggestion)}`
        return (
          <button
            key={row.suggestion.id}
            type="button"
            className="stagewatch-action-button"
            disabled={state === 'creating' || state === 'active'}
            onClick={() => {
              if (state === 'available' || state === 'error') onCreate(row)
            }}
          >
            {copy}
          </button>
        )
      })}
    </span>
  )
}

/** Local UI refresh cadence — NOT related to the ≥15-minute GitHub interval. */
const NOTIFICATION_POLL_MS = 10_000

interface NotificationBellProps {
  /** Framework session kit (the slot is per-session chrome; the bell data is app-wide). */
  sessionId: string
  remote: StagewatchRemoteNamespace | undefined
}

/**
 * Persistent notification bell (P2.6): unread badge + newest-first list +
 * explicit per-item acknowledge.
 *
 * Data path: client POLLING only (`getUnreadNotificationCount` +
 * `listNotifications`, immediate on mount then every 10s). No custom
 * host→client forwarded events (Constraint B). A failed poll RETAINS the
 * last-known-good state — it never zeroes the badge. Overlap protection
 * skips a poll while one is in flight; the timer dies on unmount.
 *
 * Acknowledge is exclusively user-initiated: opening the panel, rendering
 * the list, or a poll never acknowledges. The summary renders as a React
 * text node (never innerHTML).
 */
export function NotificationBell({ remote }: NotificationBellProps) {
  const [unreadCount, setUnreadCount] = useState<number | null>(null)
  const [items, setItems] = useState<WatchNotificationView[] | null>(null)
  const [open, setOpen] = useState(false)
  const [ackFailed, setAckFailed] = useState<string | null>(null)

  useEffect(() => {
    const api = remote
    if (api === undefined) return
    let alive = true
    let inFlight = false
    const poll = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const [countCarried, listCarried] = await Promise.all([
          api.getUnreadNotificationCount({}),
          api.listNotifications({ limit: 50 }),
        ])
        if (!alive) return
        // Outer transport envelope: on failure retain the last-known state.
        if (countCarried.ok === false || listCarried.ok === false) return
        const count = countCarried.value
        const list = listCarried.value
        // Inner business envelope: same retention rule.
        if (count.ok === false || list.ok === false) return
        setUnreadCount(count.value.count)
        setItems(list.value)
      } catch {
        // Poll failure: never zero the badge; keep the last-known-good state.
      } finally {
        inFlight = false
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), NOTIFICATION_POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [remote])

  // Nothing durable yet → render nothing (the component stays mounted and
  // polling, so the bell appears the moment a notification exists).
  if (unreadCount === null || items === null || items.length === 0) return null

  const onAcknowledge = (id: string) => {
    if (remote === undefined) return
    setAckFailed(null)
    remote
      .acknowledgeNotification({ notificationId: id })
      .then((carried: RemoteResult<NotificationResult>) => {
        if (carried.ok === false) {
          setAckFailed(id)
          return
        }
        const business = carried.value
        if (business.ok === false) {
          setAckFailed(id)
          return
        }
        const acknowledged = business.value
        const wasUnread = (items.find((n) => n.id === id)?.acknowledgedAt ?? null) === null
        setItems((current) =>
          current === null ? current : current.map((n) => (n.id === id ? acknowledged : n)),
        )
        if (wasUnread) {
          setUnreadCount((current) => (current === null ? current : Math.max(0, current - 1)))
        }
      })
      .catch(() => setAckFailed(id))
  }

  return (
    <span className="stagewatch-notifications" data-testid="stagewatch-notification-bell">
      <button
        type="button"
        className="stagewatch-notification-trigger"
        aria-expanded={open}
        aria-label={
          unreadCount > 0 ? `${unreadCount} 条未读监控通知` : '监控通知'
        }
        onClick={() => setOpen((value) => !value)}
      >
        通知{unreadCount > 0 ? ` · ${unreadCount}` : ''}
      </button>
      {open ? (
        <ul className="stagewatch-notification-list" aria-label="监控通知">
          {items.map((notification) => {
            const unread = notification.acknowledgedAt === null
            return (
              <li
                key={notification.id}
                className={
                  unread
                    ? 'stagewatch-notification-item stagewatch-notification-item-unread'
                    : 'stagewatch-notification-item'
                }
              >
                <span className="stagewatch-notification-summary">{notification.summary}</span>
                <span className="stagewatch-notification-time">{notification.createdAt}</span>
                {unread ? (
                  <button
                    type="button"
                    className="stagewatch-notification-ack"
                    onClick={() => onAcknowledge(notification.id)}
                  >
                    {ackFailed === notification.id ? '标记失败 · 重试' : '标记已读'}
                  </button>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </span>
  )
}

export function apply(ctx: Context): void {
  // Mount the Remote namespace from THIS fiber, which does not depend on it:
  // a fiber that must mount its own dependency cannot also declare that
  // dependency in its inject (it would never activate before the mount runs).
  // The UI entries live in a nested fiber that DECLARES `remote.stagewatch` —
  // the Cordis contract requires the consuming fiber to declare
  // `remote.<namespace>` in its inject (verified against @deepseek-ai/cordis
  // 0.1.1-rc.2: `ctx.remote.<ns>` resolves through the traced service to
  // `ctx["remote.<ns>"]`, which the resolution walk only finds in a fiber
  // whose inject declares it; without it the walk throws
  // `cannot get property "remote.stagewatch" without inject`).
  void ctx.remote.$mount(STAGEWATCH_REMOTE).catch((error: unknown) => {
    console.error('stagewatch: remote mount failed', error)
  })
  ctx.plugin({
    name: 'dsh-stagewatch.ui',
    inject: ['slots', 'remote', 'remote.stagewatch'],
    apply: (uiCtx) => {
      uiCtx.slots.inject('conversation.chat.assistant-actions', () =>
        uiCtx.slots.register(
          {
            name: 'conversation.chat.assistant-actions',
            id: 'stagewatch',
            order: 20,
            inject: () => ({ remote: uiCtx.remote.stagewatch }),
          },
          WatchActionButton as never,
        ),
      )
      uiCtx.slots.inject('conversation.session.header.actions', () =>
        uiCtx.slots.register(
          {
            name: 'conversation.session.header.actions',
            id: 'stagewatch-notifications',
            order: 20,
            inject: () => ({ remote: uiCtx.remote.stagewatch }),
          },
          NotificationBell as never,
        ),
      )
    },
  })
}
