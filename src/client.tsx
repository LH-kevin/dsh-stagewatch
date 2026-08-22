import { useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
// Loads the conversation SlotMap augmentation (assistant-actions declaration).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ConversationSnapshot } from '@deepseek-ai/dsh-client-runtime/client'
import { STAGEWATCH_REMOTE, type StagewatchRemoteNamespace } from './remote/typert-client.js'
import type {
  ListWatchSuggestionsResult,
  WatchSuggestionView,
  WatchTaskListResult,
  WatchTaskResult,
  WatchTaskView,
} from './remote/contract.js'

/**
 * dsh-stagewatch — browser half (P2.3).
 *
 * Contributions:
 *   1. `ctx.remote.$mount(STAGEWATCH_REMOTE)` — self-mounted StageWatch RPC
 *      namespace (`ctx.remote.stagewatch`), no api-remotes assembly change.
 *   2. `conversation.chat.assistant-actions` entry (`stagewatch`, order 20):
 *      for each finalized assistant message of a turn, renders one action per
 *      unconsumed WatchSuggestion bound to THAT turn (durable
 *      sessionId + turn identity, never a latest-message heuristic).
 *
 * Consent invariant: rendering performs no RPC mutations; the ONLY mutation
 * is the user's explicit click → `createWatchTask({suggestionId})`.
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

export function apply(ctx: Context): void {
  void ctx.remote.$mount(STAGEWATCH_REMOTE).catch((error: unknown) => {
    console.error('stagewatch: remote mount failed', error)
  })
  ctx.slots.inject('conversation.chat.assistant-actions', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.assistant-actions',
        id: 'stagewatch',
        order: 20,
        inject: () => ({ remote: ctx.remote.stagewatch }),
      },
      WatchActionButton as never,
    ),
  )
}
