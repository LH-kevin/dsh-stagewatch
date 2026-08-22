import { describe, expect, it } from 'vitest'
import { GitHubHttpClient } from '../src/github/http'
import { GitHubWatchProviderImpl } from '../src/github/provider'
import { staticGitHubToken } from '../src/github/credential'
import {
  aggregateCheckState,
  aggregateReviewState,
  commentExcerpt,
  normalizeAssignees,
  normalizeLabels,
  parseRepositoryUrl,
  selectRelevantComment,
} from '../src/github/normalize'
import {
  checkRunsPayload,
  combinedStatusPayload,
  commentPayload,
  createMockFetch,
  issuePayload,
  prPayload,
  reviewPayload,
} from './github-fixtures'
import type { CombinedStatusDto, ReviewDto } from '../src/github/dto'

const TARGET = {
  kind: 'github_pull_request' as const,
  repository: { owner: 'BerriAI', repo: 'litellm' },
  number: 37677,
}
const SHA = 'abc123def456'

describe('determinism — normalization is order-insensitive', () => {
  it('reordered labels produce identical normalized output', () => {
    expect(normalizeLabels([{ name: 'bug' }, { name: 'agent' }])).toEqual(
      normalizeLabels([{ name: 'agent' }, { name: 'bug' }]),
    )
    expect(normalizeLabels([{ name: 'bug' }, { name: 'bug' }, { name: 'agent' }])).toEqual([
      'agent',
      'bug',
    ])
  })

  it('reordered assignees produce identical normalized output', () => {
    expect(normalizeAssignees([{ login: 'bob' }, { login: 'alice' }])).toEqual(
      normalizeAssignees([{ login: 'alice' }, { login: 'bob' }]),
    )
  })

  it('reordered reviews produce the same reviewState', () => {
    const reviewsA: ReviewDto[] = [
      reviewPayload({ id: 1, state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z' }) as never,
      reviewPayload({ id: 2, state: 'CHANGES_REQUESTED', submitted_at: '2026-01-02T00:00:00Z' }) as never,
    ]
    const reviewsB = [...reviewsA].reverse()
    expect(aggregateReviewState(reviewsA, 0)).toBe('CHANGES_REQUESTED')
    expect(aggregateReviewState(reviewsB, 0)).toBe(aggregateReviewState(reviewsA, 0))
  })

  it('reordered checks produce the same checkState', () => {
    const runs = [
      { status: 'completed', conclusion: 'success' },
      { status: 'completed', conclusion: 'failure' },
    ]
    const combined: CombinedStatusDto = { state: 'success' }
    expect(aggregateCheckState(runs, combined)).toBe('failure')
    expect(aggregateCheckState([...runs].reverse(), combined)).toBe('failure')
  })

  it('reordered comments select the same relevant comment', () => {
    const a = commentPayload({ id: 1, created_at: '2026-01-01T00:00:00Z', body: 'older' }) as never
    const b = commentPayload({ id: 2, created_at: '2026-01-02T00:00:00Z', body: 'newer' }) as never
    expect(selectRelevantComment([a, b])).toEqual(selectRelevantComment([b, a]))
    expect(selectRelevantComment([a, b])?.body).toBe('newer')
  })

  it('duplicate arrays normalize identically', () => {
    expect(normalizeLabels([{ name: 'bug' }, { name: 'bug' }])).toEqual(['bug'])
    expect(normalizeAssignees([{ login: 'alice' }, { login: 'alice' }])).toEqual(['alice'])
  })

  it('pagination boundaries do not alter the relevant-comment result', async () => {
    // Two pages of comments vs one combined page → same relevant comment.
    const comments = [
      commentPayload({ id: 1, created_at: '2026-01-01T00:00:00Z' }),
      commentPayload({ id: 2, created_at: '2026-01-02T00:00:00Z' }),
    ]
    const singlePage = new GitHubWatchProviderImpl(
      new GitHubHttpClient({
        fetchImpl: createMockFetch({
          [`/repos/BerriAI/litellm/pulls/37677`]: { status: 200, body: prPayload() },
          [`/repos/BerriAI/litellm/pulls/37677/reviews`]: { status: 200, body: [] },
          [`/repos/BerriAI/litellm/commits/${SHA}/check-runs`]: { status: 200, body: checkRunsPayload([]) },
          [`/repos/BerriAI/litellm/commits/${SHA}/status`]: { status: 200, body: combinedStatusPayload() },
          [`/repos/BerriAI/litellm/issues/37677/comments`]: { status: 200, body: comments },
        }).fetchImpl,
      }),
      staticGitHubToken(null),
    )
    const paged = new GitHubWatchProviderImpl(
      new GitHubHttpClient({
        fetchImpl: createMockFetch({
          [`/repos/BerriAI/litellm/pulls/37677`]: { status: 200, body: prPayload() },
          [`/repos/BerriAI/litellm/pulls/37677/reviews`]: { status: 200, body: [] },
          [`/repos/BerriAI/litellm/commits/${SHA}/check-runs`]: { status: 200, body: checkRunsPayload([]) },
          [`/repos/BerriAI/litellm/commits/${SHA}/status`]: { status: 200, body: combinedStatusPayload() },
          [`/repos/BerriAI/litellm/issues/37677/comments`]: (url: URL) => {
            const page = url.searchParams.get('page') ?? '1'
            const headers: Record<string, string> =
              page === '1'
                ? { 'content-type': 'application/json', link: `<https://api.github.com/repos/BerriAI/litellm/issues/37677/comments?per_page=100&page=2>; rel="next"` }
                : { 'content-type': 'application/json' }
            return {
              status: 200,
              body: page === '1' ? [comments[0]] : [comments[1]],
              headers,
            }
          },
        }).fetchImpl,
      }),
      staticGitHubToken(null),
    )
    const a = await singlePage.getSnapshot(TARGET)
    const b = await paged.getSnapshot(TARGET)
    expect(b).toEqual(a)
    expect(a.latestRelevantComment?.id).toBe('2')
  })

  it('repository URL parsing is canonical', () => {
    expect(parseRepositoryUrl('https://api.github.com/repos/BerriAI/litellm')).toEqual({
      owner: 'BerriAI',
      repo: 'litellm',
    })
    expect(parseRepositoryUrl('not-a-url')).toBeUndefined()
  })
})

describe('determinism — comment excerpt', () => {
  it('collapses whitespace and truncates at 500 chars', () => {
    expect(commentExcerpt('  hello \n world ')).toBe('hello world')
    expect(commentExcerpt('x'.repeat(700)).length).toBe(500)
  })
})

void issuePayload
