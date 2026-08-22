import type { WatchTask } from '../model/task.js'
import type { WatchEvent } from '../model/event.js'
import type { SemanticChange } from '../watcher/diff.js'

/**
 * NotificationFormatter (frozen P2.6) — pure, deterministic, human-readable
 * summaries. No LLM, no GitHub access, no credentials, no raw payload, no
 * full comment bodies. Every current WatchEventType is covered; an unknown or
 * unreconstructable change fails explicit (never a generic "something
 * changed").
 */
export class NotificationProjectionError extends Error {}

export function formatNotification(
  task: WatchTask,
  event: WatchEvent,
  change: SemanticChange,
): string {
  const target = task.target
  const label =
    target.kind === 'github_pull_request'
      ? `${target.repository.repo} PR #${target.number}`
      : `${target.repository.repo} Issue #${target.number}`
  const payload = change.fingerprintInput as Record<string, unknown>
  const to = typeof payload.to === 'string' ? payload.to : undefined
  const from = typeof payload.from === 'string' ? payload.from : undefined
  const number = typeof payload.number === 'number' ? payload.number : undefined
  const action = typeof payload.action === 'string' ? payload.action : undefined

  switch (change.type) {
    case 'state-change':
      if (target.kind === 'github_pull_request') {
        if (to === 'merged') return `${label} 已合并。`
        if (from === 'open' && to === 'closed') return `${label} 已关闭且未合并。`
        if (from === 'closed' && to === 'open') return `${label} 已重新打开。`
      } else {
        if (to === 'closed') return `${label} 已关闭。`
        if (to === 'open') return `${label} 已重新打开。`
      }
      break
    case 'draft-change':
      return to === 'ready' ? `${label} 已准备就绪（Draft → Ready for review）。` : `${label} 已转为草稿。`
    case 'review-change':
      return to === 'approved' ? `${label} 已获得批准（Approved）。` : `${label} 收到 Changes Requested。`
    case 'ci-change':
      if (to === 'success') return `${label} 的 CI 已通过。`
      if (to === 'failure') return `${label} 的 CI 失败。`
      return `${label} 的 CI 重新运行中。`
    case 'comment':
      return `${label} 有新的维护者评论。`
    case 'labels-change':
      return `${label} 的标签已变更。`
    case 'assignees-change':
      return `${label} 的负责人已变更。`
    case 'linked-pr-change':
      if (action === 'added' && number !== undefined) return `${label} 新关联了 PR #${number}。`
      if (to !== undefined && number !== undefined) {
        return `${label} 关联的 PR #${number} 状态变为${stateLabel(to)}。`
      }
      break
  }
  throw new NotificationProjectionError(
    `cannot format notification for event ${event.id} type ${change.type} (task ${task.id})`,
  )
}

function stateLabel(state: string): string {
  if (state === 'merged') return '已合并'
  if (state === 'open') return '已打开'
  if (state === 'closed') return '已关闭'
  return state
}
