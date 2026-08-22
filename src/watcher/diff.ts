import { createHash } from 'node:crypto'
import type { WatchSnapshot } from '../model/snapshot.js'
import type { WatchEventType } from '../model/event.js'

/**
 * MeaningfulChangeDetector (frozen P2.5) — pure, deterministic semantic diff.
 *
 * diff(previous, current) → SemanticChange[]
 *
 *   - Only explicit semantic fields produce events; `updatedAt`, comment
 *     excerpts, and future metadata never do.
 *   - Event order is fixed by the frozen priority below.
 *   - Every change carries a canonical payload whose SHA-256 is its stable
 *     fingerprint; the coordinator forms
 *     `dedupeKey = "<taskId>:<type>:<fingerprint>"` (P2.2 contract).
 *   - Fingerprints never include credentials, HTTP metadata, poll timestamps,
 *     or unordered arrays.
 */

export interface SemanticChange {
  type: WatchEventType
  /** The whole previous snapshot (null for a first-observed semantic fact). */
  previous: WatchSnapshot | null
  /** The whole current snapshot. */
  current: WatchSnapshot
  /** Canonical JSON payload identifying THIS change (fingerprint input). */
  fingerprintInput: Record<string, unknown>
}

export function sha256(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export function changeFingerprint(change: SemanticChange): string {
  return sha256({ type: change.type, ...change.fingerprintInput })
}

// ── canonical semantic facts ────────────────────────────────────────────────

/** PR lifecycle: merged is MORE specific than plain closed. */
export function prLifecycle(snapshot: Extract<WatchSnapshot, { kind: 'pull_request' }>): string {
  if (snapshot.merged) return 'merged'
  return snapshot.state
}

/** Review decision: null and REVIEW_REQUIRED both mean "no decision yet". */
export function reviewDecision(
  state: Extract<WatchSnapshot, { kind: 'pull_request' }>['reviewState'],
): 'approved' | 'changes_requested' | 'none' {
  if (state === 'APPROVED') return 'approved'
  if (state === 'CHANGES_REQUESTED') return 'changes_requested'
  return 'none'
}

const CI_TRANSITIONS = new Set([
  'pending:success',
  'pending:failure',
  'failure:success',
  'success:failure',
  'failure:pending',
  'success:pending',
])

function linkedPrKey(owner: string, repo: string, number: number): string {
  return `${owner}/${repo}#${number}`
}

// ── diff ────────────────────────────────────────────────────────────────────

export function diff(previous: WatchSnapshot | null, current: WatchSnapshot): SemanticChange[] {
  if (previous === null) return []
  if (current.kind === 'pull_request' && previous.kind === 'pull_request') {
    return diffPullRequest(previous, current)
  }
  if (current.kind === 'issue' && previous.kind === 'issue') {
    return diffIssue(previous, current)
  }
  return []
}

function diffPullRequest(
  previous: Extract<WatchSnapshot, { kind: 'pull_request' }>,
  current: Extract<WatchSnapshot, { kind: 'pull_request' }>,
): SemanticChange[] {
  const changes: SemanticChange[] = []
  const push = (type: WatchEventType, fingerprintInput: Record<string, unknown>) => {
    changes.push({ type, previous, current, fingerprintInput })
  }

  // 1. lifecycle (merged > closed)
  const fromLifecycle = prLifecycle(previous)
  const toLifecycle = prLifecycle(current)
  if (
    (fromLifecycle === 'open' && (toLifecycle === 'merged' || toLifecycle === 'closed')) ||
    (fromLifecycle === 'closed' && toLifecycle === 'open')
  ) {
    push('state-change', { from: fromLifecycle, to: toLifecycle })
  }

  // 2. draft / readiness
  if (previous.draft === true && current.draft === false) {
    push('draft-change', { from: 'draft', to: 'ready' })
  } else if (previous.draft === false && current.draft === true) {
    push('draft-change', { from: 'ready', to: 'draft' })
  }

  // 3. review (only into an actual decision)
  const fromReview = reviewDecision(previous.reviewState)
  const toReview = reviewDecision(current.reviewState)
  if (
    fromReview !== toReview &&
    (toReview === 'approved' || toReview === 'changes_requested')
  ) {
    push('review-change', { from: fromReview, to: toReview })
  }

  // 4. CI (explicit transition matrix)
  const ciKey = `${previous.checkState ?? 'none'}:${current.checkState ?? 'none'}`
  if (CI_TRANSITIONS.has(ciKey)) {
    push('ci-change', { from: previous.checkState ?? 'none', to: current.checkState ?? 'none' })
  }

  // 5. relevant comment (identity = comment id, not the excerpt)
  const previousCommentId = previous.latestRelevantComment?.id ?? null
  const currentCommentId = current.latestRelevantComment?.id ?? null
  if (currentCommentId !== null && currentCommentId !== previousCommentId) {
    push('comment', { commentId: currentCommentId })
  }

  return changes
}

function diffIssue(
  previous: Extract<WatchSnapshot, { kind: 'issue' }>,
  current: Extract<WatchSnapshot, { kind: 'issue' }>,
): SemanticChange[] {
  const changes: SemanticChange[] = []
  const push = (type: WatchEventType, fingerprintInput: Record<string, unknown>) => {
    changes.push({ type, previous, current, fingerprintInput })
  }

  // 1. lifecycle
  if (previous.state === 'open' && current.state === 'closed') {
    push('state-change', { from: 'open', to: 'closed' })
  } else if (previous.state === 'closed' && current.state === 'open') {
    push('state-change', { from: 'closed', to: 'open' })
  }

  // 2. labels (one aggregate event; added/removed sorted)
  const previousLabels = new Set(previous.labels)
  const currentLabels = new Set(current.labels)
  const addedLabels = current.labels.filter((label) => !previousLabels.has(label))
  const removedLabels = previous.labels.filter((label) => !currentLabels.has(label))
  if (addedLabels.length > 0 || removedLabels.length > 0) {
    push('labels-change', { added: addedLabels, removed: removedLabels })
  }

  // 3. assignees (one aggregate event)
  const previousAssignees = new Set(previous.assignees)
  const currentAssignees = new Set(current.assignees)
  const addedAssignees = current.assignees.filter((a) => !previousAssignees.has(a))
  const removedAssignees = previous.assignees.filter((a) => !currentAssignees.has(a))
  if (addedAssignees.length > 0 || removedAssignees.length > 0) {
    push('assignees-change', { added: addedAssignees, removed: removedAssignees })
  }

  // 4. relevant comment
  const previousCommentId = previous.latestRelevantComment?.id ?? null
  const currentCommentId = current.latestRelevantComment?.id ?? null
  if (currentCommentId !== null && currentCommentId !== previousCommentId) {
    push('comment', { commentId: currentCommentId })
  }

  // 5. linked PR added (per PR, canonical key order)
  const previousLinked = new Map(
    previous.linkedPullRequests.map((pr) => [
      linkedPrKey(pr.repository.owner, pr.repository.repo, pr.number),
      pr,
    ]),
  )
  const currentLinked = new Map(
    current.linkedPullRequests.map((pr) => [
      linkedPrKey(pr.repository.owner, pr.repository.repo, pr.number),
      pr,
    ]),
  )
  const addedKeys = [...currentLinked.keys()].filter((key) => !previousLinked.has(key))
  for (const key of addedKeys) {
    const pr = currentLinked.get(key)!
    push('linked-pr-change', {
      repo: `${pr.repository.owner}/${pr.repository.repo}`,
      number: pr.number,
      action: 'added',
    })
  }

  // 6. linked PR status changes (per PR, canonical key order)
  const bothKeys = [...currentLinked.keys()].filter((key) => previousLinked.has(key))
  const statusTransitions = new Set(['open:merged', 'open:closed', 'closed:open'])
  for (const key of bothKeys) {
    const from = previousLinked.get(key)!.state
    const to = currentLinked.get(key)!.state
    const transition = `${from}:${to}`
    if (statusTransitions.has(transition)) {
      const pr = currentLinked.get(key)!
      push('linked-pr-change', {
        repo: `${pr.repository.owner}/${pr.repository.repo}`,
        number: pr.number,
        from,
        to,
      })
    }
  }

  return changes
}
