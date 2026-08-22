import { z } from 'zod'
import { githubRepositorySchema } from './target.js'

/**
 * Normalized WatchSnapshot (frozen P2.2). Only meaningful-diff-relevant data
 * is persisted; full GitHub REST payloads are never stored.
 *
 * Normalization contract for array fields (labels / assignees / linked PRs):
 *   - dedupe by value (linked PRs by owner/repo/number)
 *   - ascending sort (localeCompare; numeric PR numbers via string key)
 * A snapshot MUST be produced through these helpers so that
 * `["bug","agent"]` and `["agent","bug"]` are the same state.
 */
export const CHECK_STATES = ['pending', 'success', 'failure', 'skipped', 'unknown'] as const
export type CheckState = (typeof CHECK_STATES)[number]

export const REVIEW_STATES = ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'] as const
export type ReviewState = (typeof REVIEW_STATES)[number]

export const commentMetadataSchema = z.strictObject({
  id: z.string().min(1),
  author: z.string().min(1),
  authorRole: z.enum(['maintainer', 'reviewer', 'author', 'bot', 'other']),
  body: z.string(),
  createdAt: z.string().min(1),
})
export type CommentMetadata = z.infer<typeof commentMetadataSchema>

export const linkedPullRequestSchema = z.strictObject({
  repository: githubRepositorySchema,
  number: z.number().int().min(1),
  state: z.enum(['open', 'closed', 'merged']),
})
export type LinkedPullRequest = z.infer<typeof linkedPullRequestSchema>

export const pullRequestSnapshotSchema = z.strictObject({
  kind: z.literal('pull_request'),
  state: z.enum(['open', 'closed']),
  merged: z.boolean(),
  draft: z.boolean(),
  updatedAt: z.string().min(1),
  reviewState: z.enum(REVIEW_STATES).nullable(),
  checkState: z.enum(CHECK_STATES).nullable(),
  latestRelevantComment: commentMetadataSchema.nullable(),
})
export type PullRequestSnapshot = z.infer<typeof pullRequestSnapshotSchema>

export const issueSnapshotSchema = z.strictObject({
  kind: z.literal('issue'),
  state: z.enum(['open', 'closed']),
  updatedAt: z.string().min(1),
  labels: z.array(z.string().min(1)),
  assignees: z.array(z.string().min(1)),
  latestRelevantComment: commentMetadataSchema.nullable(),
  linkedPullRequests: z.array(linkedPullRequestSchema),
})
export type IssueSnapshot = z.infer<typeof issueSnapshotSchema>

export const watchSnapshotSchema = z.discriminatedUnion('kind', [
  pullRequestSnapshotSchema,
  issueSnapshotSchema,
])
export type WatchSnapshot = z.infer<typeof watchSnapshotSchema>

/** Dedupe + ascending sort by localeCompare. Frozen normalization rule. */
export function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b))
}

function linkedPrKey(p: LinkedPullRequest): string {
  return `${p.repository.owner}/${p.repository.repo}#${p.number}`
}

/** Dedupe by owner/repo/number + ascending sort by that key. Frozen rule. */
export function sortedUniqueLinkedPullRequests(
  items: readonly LinkedPullRequest[],
): LinkedPullRequest[] {
  const seen = new Set<string>()
  const out: LinkedPullRequest[] = []
  for (const item of items) {
    const key = linkedPrKey(item)
    if (!seen.has(key)) {
      seen.add(key)
      out.push(item)
    }
  }
  return out.sort((a, b) => linkedPrKey(a).localeCompare(linkedPrKey(b)))
}
