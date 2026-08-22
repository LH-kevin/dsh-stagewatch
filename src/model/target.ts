import { z } from 'zod'

/**
 * WatchTarget (frozen P2.2). Canonical identity is
 * `github:<owner>/<repo>:<kind>:<number>` — never the URL. The URL is derived.
 */
export const githubRepositorySchema = z.strictObject({
  owner: z.string().min(1),
  repo: z.string().min(1),
})
export type GitHubRepository = z.infer<typeof githubRepositorySchema>

export const githubPullRequestTargetSchema = z.strictObject({
  kind: z.literal('github_pull_request'),
  repository: githubRepositorySchema,
  number: z.number().int().min(1),
})
export const githubIssueTargetSchema = z.strictObject({
  kind: z.literal('github_issue'),
  repository: githubRepositorySchema,
  number: z.number().int().min(1),
})

export const watchTargetSchema = z.discriminatedUnion('kind', [
  githubPullRequestTargetSchema,
  githubIssueTargetSchema,
])
export type WatchTarget = z.infer<typeof watchTargetSchema>
export type WatchTargetKind = WatchTarget['kind']

/** Canonical identity for deduplication and lookups. */
export function canonicalTargetKey(target: WatchTarget): string {
  return `github:${target.repository.owner}/${target.repository.repo}:${target.kind}:${target.number}`
}

/** Derived presentation URL — never persisted as identity. */
export function targetUrl(target: WatchTarget): string {
  const base = `https://github.com/${target.repository.owner}/${target.repository.repo}`
  return target.kind === 'github_pull_request'
    ? `${base}/pull/${target.number}`
    : `${base}/issues/${target.number}`
}
