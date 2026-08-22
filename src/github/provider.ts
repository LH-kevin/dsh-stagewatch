import { z } from 'zod'
import type { WatchTarget } from '../model/target.js'
import type { WatchSnapshot } from '../model/snapshot.js'
import { watchSnapshotSchema } from '../model/snapshot.js'
import type { GitHubHttpClient } from './http.js'
import type { GitHubCredentialProvider } from './credential.js'
import {
  aggregateCheckState,
  aggregateReviewState,
  normalizeAssignees,
  normalizeLabels,
  normalizeLinkedPullRequests,
  normalizeTimestamp,
  selectRelevantComment,
} from './normalize.js'
import {
  checkRunDtoSchema,
  checkRunsPageDtoSchema,
  combinedStatusDtoSchema,
  commentDtoSchema,
  issueDtoSchema,
  pullRequestDtoSchema,
  reviewDtoSchema,
  timelineEventDtoSchema,
  type CheckRunDto,
  type CommentDto,
  type ReviewDto,
  type TimelineEventDto,
} from './dto.js'
import { GitHubInvalidPayloadError, GitHubTargetKindMismatchError } from './errors.js'

/**
 * GitHubWatchProvider — pure remote-read + normalization component (P2.4).
 *
 *   transport → raw REST DTO (zod boundary) → normalization → WatchSnapshot
 *
 * The provider NEVER writes persistence, NEVER produces WatchEvents, NEVER
 * starts timers, and knows nothing about repositories. `getSnapshot` either
 * resolves to a valid WatchSnapshot or throws a typed GitHubProviderError.
 */
export interface GitHubWatchProvider {
  getSnapshot(target: WatchTarget): Promise<WatchSnapshot>
}

export interface GitHubWatchProviderOptions {
  maxLinkedPrs?: number
}

export const DEFAULT_MAX_LINKED_PRS = 8

export class GitHubWatchProviderImpl implements GitHubWatchProvider {
  private readonly maxLinkedPrs: number
  constructor(
    private readonly http: GitHubHttpClient,
    private readonly credentials: GitHubCredentialProvider,
    options: GitHubWatchProviderOptions = {},
  ) {
    this.maxLinkedPrs = options.maxLinkedPrs ?? DEFAULT_MAX_LINKED_PRS
  }

  async getSnapshot(target: WatchTarget): Promise<WatchSnapshot> {
    const token = await this.credentials.token()
    const snapshot =
      target.kind === 'github_pull_request'
        ? await this.fetchPullRequest(target, token)
        : await this.fetchIssue(target, token)
    return watchSnapshotSchema.parse(snapshot)
  }

  // ── pull request ──────────────────────────────────────────────────────────

  private async fetchPullRequest(target: WatchTarget, token: string | null): Promise<WatchSnapshot> {
    const base = `/repos/${target.repository.owner}/${target.repository.repo}`
    const pr = parseOrThrow(pullRequestDtoSchema, await this.http.get(base + `/pulls/${target.number}`, token), 'pull request payload')
    if (pr.state !== 'open' && pr.state !== 'closed') {
      throw new GitHubInvalidPayloadError(`unknown pull request state: ${pr.state}`)
    }

    const [reviews, checkRuns, combined, comments] = await Promise.all([
      this.http
        .getAllPages(base + `/pulls/${target.number}/reviews`, arrayItems, token)
        .then((items) => parseItems(reviewDtoSchema, items, 'reviews payload')),
      this.http
        .getAllPages(base + `/commits/${pr.head.sha}/check-runs`, (body) => {
          const page = parseOrThrow(checkRunsPageDtoSchema, body, 'check-runs payload')
          return page.check_runs
        }, token)
        .then((items) => parseItems(checkRunDtoSchema, items, 'check-runs payload')),
      this.http.get(base + `/commits/${pr.head.sha}/status`, token).then((body) =>
        parseOrThrow(combinedStatusDtoSchema, body, 'combined status payload'),
      ),
      this.http
        .getAllPages(base + `/issues/${target.number}/comments`, arrayItems, token)
        .then((items) => parseItems(commentDtoSchema, items, 'comments payload')),
    ])

    const requestedReviewerCount =
      (pr.requested_reviewers?.length ?? 0) + (pr.requested_teams?.length ?? 0)

    const snapshot = {
      kind: 'pull_request' as const,
      state: pr.state,
      merged: pr.merged,
      draft: pr.draft ?? false,
      updatedAt: normalizeTimestamp(pr.updated_at),
      reviewState: aggregateReviewState(reviews, requestedReviewerCount),
      checkState: aggregateCheckState(checkRuns, combined),
      latestRelevantComment: selectRelevantComment(comments),
    }
    return watchSnapshotSchema.parse(snapshot)
  }

  // ── issue ─────────────────────────────────────────────────────────────────

  private async fetchIssue(target: WatchTarget, token: string | null): Promise<WatchSnapshot> {
    const base = `/repos/${target.repository.owner}/${target.repository.repo}`
    const issue = parseOrThrow(issueDtoSchema, await this.http.get(base + `/issues/${target.number}`, token), 'issue payload')
    if (issue.pull_request !== undefined) {
      throw new GitHubTargetKindMismatchError(
        `issue target #${target.number} resolved to a pull request`,
      )
    }
    if (issue.state !== 'open' && issue.state !== 'closed') {
      throw new GitHubInvalidPayloadError(`unknown issue state: ${issue.state}`)
    }

    const [comments, timeline] = await Promise.all([
      this.http
        .getAllPages(base + `/issues/${target.number}/comments`, arrayItems, token)
        .then((items) => parseItems(commentDtoSchema, items, 'comments payload')),
      this.http
        .getAllPages(base + `/issues/${target.number}/timeline`, arrayItems, token)
        .then((items) => parseItems(timelineEventDtoSchema, items, 'timeline payload')),
    ])

    const linkedPullRequests = await normalizeLinkedPullRequests(
      timeline,
      async (owner, repo, number) => {
        const linked = parseOrThrow(
          pullRequestDtoSchema,
          await this.http.get(`/repos/${owner}/${repo}/pulls/${number}`, token),
          'linked pull request payload',
        )
        return linked.state === 'open' ? 'open' : 'closed'
      },
      target.repository,
      this.maxLinkedPrs,
    )

    const snapshot = {
      kind: 'issue' as const,
      state: issue.state,
      updatedAt: normalizeTimestamp(issue.updated_at),
      labels: normalizeLabels(issue.labels),
      assignees: normalizeAssignees(issue.assignees),
      latestRelevantComment: selectRelevantComment(comments),
      linkedPullRequests,
    }
    return watchSnapshotSchema.parse(snapshot)
  }
}

function arrayItems(body: unknown): unknown[] {
  if (!Array.isArray(body)) {
    throw new GitHubInvalidPayloadError('expected an array response')
  }
  return body
}

function parseOrThrow<T extends z.ZodTypeAny>(schema: T, value: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new GitHubInvalidPayloadError(`invalid ${what}: ${result.error.message}`, {
      cause: result.error,
    })
  }
  return result.data
}

function parseItems<T extends z.ZodTypeAny>(
  schema: T,
  items: readonly unknown[],
  what: string,
): z.infer<T>[] {
  return items.map((item) => parseOrThrow(schema, item, what))
}

export type { CheckRunDto, CommentDto, ReviewDto, TimelineEventDto }
