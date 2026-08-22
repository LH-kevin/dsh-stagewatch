import { GitHubInvalidPayloadError } from './errors.js'
import { sortedUnique, sortedUniqueLinkedPullRequests, type CommentMetadata, type LinkedPullRequest, type CheckState, type ReviewState } from '../model/snapshot.js'
import type { CheckRunDto, CombinedStatusDto, CommentDto, ReviewDto, TimelineEventDto } from './dto.js'

/**
 * Deterministic normalization rules (frozen P2.4). Every function is pure and
 * order-insensitive for the semantic result: the same GitHub state always
 * produces the same snapshot, regardless of API list ordering.
 */

export const MAX_COMMENT_EXCERPT_CHARS = 500

export const MAINTAINER_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

// ── labels / assignees ──────────────────────────────────────────────────────

export function normalizeLabels(raw: readonly { name: string }[] | undefined): string[] {
  const names = (raw ?? [])
    .map((label) => label.name.trim())
    .filter((name) => name.length > 0)
  return sortedUnique(names)
}

export function normalizeAssignees(raw: readonly { login: string }[] | undefined): string[] {
  // Canonical GitHub login preserved verbatim (no lowercasing); dedupe + sort.
  const logins = (raw ?? []).map((a) => a.login).filter((login) => login.length > 0)
  return sortedUnique(logins)
}

// ── review aggregation ──────────────────────────────────────────────────────

export const KNOWN_REVIEW_STATES = new Set([
  'APPROVED',
  'CHANGES_REQUESTED',
  'COMMENTED',
  'DISMISSED',
  'PENDING',
])

/**
 * Deterministic review aggregation (frozen):
 *   1. DISMISSED reviews are excluded.
 *   2. Keep the LATEST review per reviewer: by `submitted_at` (null submits
 *      count as earliest), tie-broken by higher `id`.
 *   3. Any latest CHANGES_REQUESTED → CHANGES_REQUESTED.
 *   4. Else any latest APPROVED → APPROVED.
 *   5. Else if reviewers/teams were requested → REVIEW_REQUIRED.
 *   6. Else → null (no decision).
 * An unknown review state fails explicit (never silently approved).
 */
export function aggregateReviewState(
  reviews: readonly ReviewDto[],
  requestedReviewerCount: number,
): ReviewState | null {
  const latestByReviewer = new Map<string, ReviewDto>()
  for (const review of reviews) {
    if (review.state === 'DISMISSED') continue
    if (!KNOWN_REVIEW_STATES.has(review.state)) {
      throw new GitHubInvalidPayloadError(`unknown review state: ${review.state}`)
    }
    const login = review.user?.login ?? ''
    const current = latestByReviewer.get(login)
    if (current === undefined || isLaterReview(current, review)) {
      latestByReviewer.set(login, review)
    }
  }
  const states = [...latestByReviewer.values()].map((r) => r.state)
  if (states.includes('CHANGES_REQUESTED')) return 'CHANGES_REQUESTED'
  if (states.includes('APPROVED')) return 'APPROVED'
  if (requestedReviewerCount > 0) return 'REVIEW_REQUIRED'
  return null
}

function isLaterReview(current: ReviewDto, candidate: ReviewDto): boolean {
  const a = current.submitted_at ?? ''
  const b = candidate.submitted_at ?? ''
  if (a !== b) return b > a
  return candidate.id > current.id
}

// ── CI / check aggregation ──────────────────────────────────────────────────

export const FAILING_CHECK_CONCLUSIONS = new Set([
  'failure',
  'timed_out',
  'cancelled',
  'action_required',
  'stale',
  'startup_failure',
])
export const KNOWN_CHECK_CONCLUSIONS = new Set([
  ...FAILING_CHECK_CONCLUSIONS,
  'success',
  'neutral',
  'skipped',
])

/**
 * Deterministic CI aggregation (frozen precedence):
 *   any failing terminal check → failure
 *   else any pending/in_progress/queued check or pending combined status → pending
 *   else any success → success
 *   else only skipped/neutral → skipped
 *   else any UNKNOWN conclusion → unknown (never success)
 *   else no checks → null
 * The combined legacy status (`state`) participates at the same precedence.
 */
export function aggregateCheckState(
  checkRuns: readonly CheckRunDto[],
  combined: CombinedStatusDto,
): CheckState | null {
  const conclusions: string[] = []
  let anyNotCompleted = false
  for (const run of checkRuns) {
    if (run.status !== 'completed') {
      anyNotCompleted = true
      continue
    }
    if (run.conclusion !== null) conclusions.push(run.conclusion)
  }
  // The combined-status endpoint reports `state: "success"` even with zero
  // legacy statuses; only count it when statuses actually exist.
  const hasLegacyStatuses = (combined.total_count ?? 0) > 0
  const combinedState = combined.state
  const combinedFailing =
    hasLegacyStatuses && (combinedState === 'failure' || combinedState === 'error')
  const combinedPending = hasLegacyStatuses && combinedState === 'pending'
  const combinedSuccess = hasLegacyStatuses && combinedState === 'success'

  if (conclusions.some((c) => FAILING_CHECK_CONCLUSIONS.has(c)) || combinedFailing) {
    return 'failure'
  }
  if (anyNotCompleted || combinedPending) return 'pending'
  if (conclusions.includes('success') || combinedSuccess) return 'success'
  if (conclusions.length > 0 && conclusions.every((c) => c === 'skipped' || c === 'neutral')) {
    return 'skipped'
  }
  if (conclusions.some((c) => !KNOWN_CHECK_CONCLUSIONS.has(c))) return 'unknown'
  if (checkRuns.length === 0 && !hasLegacyStatuses) return null
  return null
}

// ── relevant comments ───────────────────────────────────────────────────────

function isBot(login: string | undefined, type: string | undefined): boolean {
  if (type === 'Bot') return true
  return login !== undefined && /\[bot\]$/.test(login)
}

/**
 * Relevant comment policy (frozen): a comment is relevant when its
 * `author_association` is OWNER / MEMBER / COLLABORATOR (maintainer-class).
 * Among relevant comments, the LATEST by `created_at` (tie-break higher id)
 * is selected. Stranger comments (CONTRIBUTOR / FIRST_TIMER / NONE / etc.)
 * are ignored. Body is stored as a ≤500-char plain-text excerpt.
 */
export function selectRelevantComment(
  comments: readonly CommentDto[],
): CommentMetadata | null {
  let selected: CommentDto | undefined
  for (const comment of comments) {
    if (!MAINTAINER_ASSOCIATIONS.has(comment.author_association)) continue
    if (selected === undefined || isLaterComment(selected, comment)) {
      selected = comment
    }
  }
  if (selected === undefined) return null
  const login = selected.user?.login ?? 'unknown'
  return {
    id: String(selected.id),
    author: login,
    authorRole: isBot(login, selected.user?.type) ? 'bot' : 'maintainer',
    body: commentExcerpt(selected.body),
    createdAt: normalizeTimestamp(selected.created_at),
  }
}

function isLaterComment(current: CommentDto, candidate: CommentDto): boolean {
  if (candidate.created_at !== current.created_at) return candidate.created_at > current.created_at
  return candidate.id > current.id
}

/** Plain-text excerpt: whitespace-collapsed, capped at MAX_COMMENT_EXCERPT_CHARS. */
export function commentExcerpt(body: string | undefined): string {
  const collapsed = (body ?? '').replace(/\s+/g, ' ').trim()
  return collapsed.length <= MAX_COMMENT_EXCERPT_CHARS
    ? collapsed
    : collapsed.slice(0, MAX_COMMENT_EXCERPT_CHARS)
}

// ── linked PRs (issues) ─────────────────────────────────────────────────────

export function parseRepositoryUrl(repositoryUrl: string): { owner: string; repo: string } | undefined {
  const match = /\/repos\/([^/]+)\/([^/]+)\/?$/.exec(repositoryUrl)
  if (match === null) return undefined
  return { owner: match[1]!, repo: match[2]! }
}

/**
 * Extract cross-referenced PR links from timeline events. Deterministic:
 * dedupe by owner/repo/number, sorted by the frozen linked-PR key. `resolveState`
 * supplies the current PR state for links whose `merged_at` is absent.
 */
export function normalizeLinkedPullRequests(
  events: readonly TimelineEventDto[],
  resolveState: (owner: string, repo: string, number: number) => Promise<'open' | 'closed'>,
  fallbackRepository: { owner: string; repo: string },
  maxLinkedPrs: number,
): Promise<LinkedPullRequest[]> {
  return resolveLinkedPullRequests(events, resolveState, fallbackRepository, maxLinkedPrs)
}

async function resolveLinkedPullRequests(
  events: readonly TimelineEventDto[],
  resolveState: (owner: string, repo: string, number: number) => Promise<'open' | 'closed'>,
  fallbackRepository: { owner: string; repo: string },
  maxLinkedPrs: number,
): Promise<LinkedPullRequest[]> {
  const collected: LinkedPullRequest[] = []
  for (const event of events) {
    if (event.event !== 'cross-referenced') continue
    const source = event.source?.issue
    if (source === undefined || source.pull_request === undefined) continue
    const repository =
      source.repository_url === undefined
        ? fallbackRepository
        : parseRepositoryUrl(source.repository_url) ?? fallbackRepository
    if (source.pull_request.merged_at !== null && source.pull_request.merged_at !== undefined) {
      collected.push({ repository, number: source.number, state: 'merged' })
    } else {
      collected.push({
        repository,
        number: source.number,
        state: await resolveState(repository.owner, repository.repo, source.number),
      })
    }
    if (collected.length >= maxLinkedPrs) break
  }
  return sortedUniqueLinkedPullRequests(collected)
}

// ── timestamps ──────────────────────────────────────────────────────────────

/** Remote semantic timestamp → ISO-8601 UTC with ms; never `new Date()` locally. */
export function normalizeTimestamp(raw: string): string {
  const time = Date.parse(raw)
  if (Number.isNaN(time)) {
    throw new GitHubInvalidPayloadError(`invalid remote timestamp: ${raw}`)
  }
  return new Date(time).toISOString()
}
