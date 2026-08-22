import { describe, expect, it } from 'vitest'
import { GitHubHttpClient } from '../src/github/http'
import { GitHubWatchProviderImpl } from '../src/github/provider'
import { staticGitHubToken } from '../src/github/credential'
import { GitHubTargetKindMismatchError, GitHubInvalidPayloadError } from '../src/github/errors'
import {
  checkRunsPayload,
  combinedStatusPayload,
  commentPayload,
  createMockFetch,
  prPayload,
  reviewPayload,
} from './github-fixtures'

const TARGET = {
  kind: 'github_pull_request' as const,
  repository: { owner: 'BerriAI', repo: 'litellm' },
  number: 37677,
}
const SHA = 'abc123def456'

function provider(
  routes: Parameters<typeof createMockFetch>[0],
  token: string | null = null,
) {
  const mock = createMockFetch(routes)
  const http = new GitHubHttpClient({ fetchImpl: mock.fetchImpl })
  const p = new GitHubWatchProviderImpl(http, staticGitHubToken(token))
  return { p, mock }
}

function prRoutes(overrides: {
  pr?: Record<string, unknown>
  reviews?: Array<Record<string, unknown>>
  checkRuns?: Array<Record<string, unknown>>
  combined?: string
  comments?: Array<Record<string, unknown>>
} = {}): Parameters<typeof createMockFetch>[0] {
  return {
    [`/repos/BerriAI/litellm/pulls/37677`]: { status: 200, body: prPayload(overrides.pr) },
    [`/repos/BerriAI/litellm/pulls/37677/reviews`]: { status: 200, body: overrides.reviews ?? [] },
    [`/repos/BerriAI/litellm/commits/${SHA}/check-runs`]: {
      status: 200,
      body: checkRunsPayload(overrides.checkRuns ?? []),
    },
    [`/repos/BerriAI/litellm/commits/${SHA}/status`]: {
      status: 200,
      body: combinedStatusPayload(overrides.combined ?? 'success'),
    },
    [`/repos/BerriAI/litellm/issues/37677/comments`]: {
      status: 200,
      body: overrides.comments ?? [],
    },
  }
}

describe('GitHub provider — PR snapshot', () => {
  it('builds an open PR snapshot with all normalized fields', async () => {
    const { p } = provider(prRoutes())
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toEqual({
      kind: 'pull_request',
      state: 'open',
      merged: false,
      draft: true,
      updatedAt: '2026-01-02T03:04:05.000Z',
      reviewState: 'REVIEW_REQUIRED',
      checkState: 'success',
      latestRelevantComment: null,
    })
  })

  it('preserves the merged semantic (closed + merged)', async () => {
    const { p } = provider(prRoutes({ pr: { state: 'closed', merged: true } }))
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ state: 'closed', merged: true })
  })

  it('closed without merge stays closed/unmerged', async () => {
    const { p } = provider(prRoutes({ pr: { state: 'closed', merged: false } }))
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ state: 'closed', merged: false })
  })

  it('draft false when ready', async () => {
    const { p } = provider(prRoutes({ pr: { draft: false } }))
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ draft: false })
  })

  it('review none when nothing was requested and no reviews exist', async () => {
    const { p } = provider(
      prRoutes({ pr: { requested_reviewers: [], requested_teams: [] } }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ reviewState: null })
  })

  it('review approved', async () => {
    const { p } = provider(prRoutes({ reviews: [reviewPayload({ state: 'APPROVED' })] }))
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ reviewState: 'APPROVED' })
  })

  it('review changes requested', async () => {
    const { p } = provider(
      prRoutes({ reviews: [reviewPayload({ state: 'CHANGES_REQUESTED' })] }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ reviewState: 'CHANGES_REQUESTED' })
  })

  it('dismissed reviews are ignored (no decision)', async () => {
    const { p } = provider(
      prRoutes({
        pr: { requested_reviewers: [] },
        reviews: [reviewPayload({ state: 'DISMISSED' })],
      }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ reviewState: null })
  })

  it('repeated reviewer state resolves deterministically (latest per reviewer wins)', async () => {
    const routes = prRoutes({
      pr: { requested_reviewers: [] },
      reviews: [
        reviewPayload({ id: 1, state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z' }),
        reviewPayload({ id: 2, state: 'CHANGES_REQUESTED', submitted_at: '2026-01-02T00:00:00Z' }),
      ],
    })
    const a = await provider(routes).p.getSnapshot(TARGET)
    const reversed = provider({
      ...routes,
      [`/repos/BerriAI/litellm/pulls/37677/reviews`]: {
        status: 200,
        body: [
          reviewPayload({ id: 2, state: 'CHANGES_REQUESTED', submitted_at: '2026-01-02T00:00:00Z' }),
          reviewPayload({ id: 1, state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z' }),
        ],
      },
    })
    const b = await reversed.p.getSnapshot(TARGET)
    expect(a).toMatchObject({ reviewState: 'CHANGES_REQUESTED' })
    expect(b).toEqual(a)
  })

  it('CI none when no checks and no legacy statuses exist', async () => {
    const { p } = provider(
      prRoutes({ checkRuns: [], combined: 'success' }),
    )
    // combinedStatusPayload('success') defaults total_count 1; force zero.
    const routes = prRoutes({ checkRuns: [] })
    routes[`/repos/BerriAI/litellm/commits/${SHA}/status`] = {
      status: 200,
      body: combinedStatusPayload('success', 0),
    }
    const { p: p2 } = provider(routes)
    const snapshot = await p2.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ checkState: null })
    void p
  })

  it('CI pending', async () => {
    const { p } = provider(
      prRoutes({ checkRuns: [{ status: 'in_progress', conclusion: null }] }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ checkState: 'pending' })
  })

  it('CI success', async () => {
    const { p } = provider(
      prRoutes({ checkRuns: [{ status: 'completed', conclusion: 'success' }] }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ checkState: 'success' })
  })

  it('CI failure', async () => {
    const { p } = provider(
      prRoutes({ checkRuns: [{ status: 'completed', conclusion: 'failure' }] }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ checkState: 'failure' })
  })

  it('mixed CI state follows the frozen precedence (failure wins)', async () => {
    const { p } = provider(
      prRoutes({
        checkRuns: [
          { status: 'completed', conclusion: 'success' },
          { status: 'completed', conclusion: 'failure' },
        ],
      }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ checkState: 'failure' })
  })

  it('unknown check conclusion maps to unknown, never success', async () => {
    const routes = prRoutes({
      checkRuns: [{ status: 'completed', conclusion: 'new_fancy_result' }],
    })
    routes[`/repos/BerriAI/litellm/commits/${SHA}/status`] = {
      status: 200,
      body: combinedStatusPayload('success', 0),
    }
    const { p } = provider(routes)
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ checkState: 'unknown' })
  })

  it('selects the latest relevant maintainer comment', async () => {
    const { p } = provider(
      prRoutes({
        comments: [
          commentPayload({ id: 1, created_at: '2026-01-01T00:00:00Z', body: 'first' }),
          commentPayload({ id: 2, created_at: '2026-01-02T00:00:00Z', body: 'second' }),
        ],
      }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({
      latestRelevantComment: { id: '2', author: 'maint', authorRole: 'maintainer' },
    })
  })

  it('ignores outsider comments (CONTRIBUTOR / FIRST_TIMER / NONE)', async () => {
    const { p } = provider(
      prRoutes({
        comments: [
          commentPayload({ author_association: 'CONTRIBUTOR', user: { login: 'stranger', type: 'User' } }),
          commentPayload({ author_association: 'NONE', user: { login: 'anon', type: 'User' } }),
        ],
      }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(snapshot).toMatchObject({ latestRelevantComment: null })
  })

  it('comment body excerpt is capped and whitespace-collapsed', async () => {
    const longBody = 'a'.repeat(1200)
    const { p } = provider(
      prRoutes({ comments: [commentPayload({ body: `  ${longBody}  ` })] }),
    )
    const snapshot = await p.getSnapshot(TARGET)
    const excerpt = (snapshot as { latestRelevantComment: { body: string } }).latestRelevantComment?.body
    expect(excerpt?.length).toBe(500)
    expect(excerpt?.endsWith('a')).toBe(true)
  })

  it('unknown review state fails explicit', async () => {
    const { p } = provider(
      prRoutes({ reviews: [reviewPayload({ state: 'NEW_STATE' })] }),
    )
    await expect(p.getSnapshot(TARGET)).rejects.toThrow(GitHubInvalidPayloadError)
  })
})

describe('GitHub provider — issue snapshot', () => {
  const issueTarget = { kind: 'github_issue' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37269 }

  function issueRoutes(overrides: {
    issue?: Record<string, unknown>
    comments?: Array<Record<string, unknown>>
    timeline?: Array<Record<string, unknown>>
    linkedPr?: Record<string, unknown>
  } = {}): Parameters<typeof createMockFetch>[0] {
    const routes: Parameters<typeof createMockFetch>[0] = {
      [`/repos/BerriAI/litellm/issues/37269`]: { status: 200, body: { state: 'open', updated_at: '2026-01-02T03:04:05Z', labels: [{ name: 'bug' }], assignees: [{ login: 'alice' }], user: { login: 'reporter', type: 'User' }, ...overrides.issue } },
      [`/repos/BerriAI/litellm/issues/37269/comments`]: { status: 200, body: overrides.comments ?? [] },
      [`/repos/BerriAI/litellm/issues/37269/timeline`]: { status: 200, body: overrides.timeline ?? [] },
    }
    if (overrides.linkedPr !== undefined) {
      routes[`/repos/BerriAI/litellm/pulls/37677`] = { status: 200, body: prPayload(overrides.linkedPr) }
    }
    return routes
  }

  it('builds an open Issue snapshot', async () => {
    const { p } = provider(issueRoutes())
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({
      kind: 'issue',
      state: 'open',
      labels: ['bug'],
      assignees: ['alice'],
      linkedPullRequests: [],
    })
  })

  it('builds a closed Issue snapshot', async () => {
    const { p } = provider(issueRoutes({ issue: { state: 'closed' } }))
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({ state: 'closed' })
  })

  it('normalizes labels deterministically (trim, dedupe, sort)', async () => {
    const { p } = provider(
      issueRoutes({
        issue: {
          labels: [{ name: ' agent ' }, { name: 'bug' }, { name: 'bug' }, { name: '' }],
        },
      }),
    )
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({ labels: ['agent', 'bug'] })
  })

  it('normalizes assignees deterministically (dedupe, canonical login, sort)', async () => {
    const { p } = provider(
      issueRoutes({
        issue: { assignees: [{ login: 'bob' }, { login: 'alice' }, { login: 'alice' }] },
      }),
    )
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({ assignees: ['alice', 'bob'] })
  })

  it('selects the relevant maintainer comment', async () => {
    const { p } = provider(
      issueRoutes({
        comments: [
          commentPayload({ author_association: 'OWNER', created_at: '2026-01-02T00:00:00Z' }),
          commentPayload({ author_association: 'CONTRIBUTOR', user: { login: 'stranger', type: 'User' } }),
        ],
      }),
    )
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({ latestRelevantComment: { author: 'maint' } })
  })

  it('ignores unrelated comments', async () => {
    const { p } = provider(
      issueRoutes({
        comments: [commentPayload({ author_association: 'FIRST_TIMER' })],
      }),
    )
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({ latestRelevantComment: null })
  })

  it('discovers linked PRs from cross-referenced timeline events with state resolution', async () => {
    const { p, mock } = provider(
      issueRoutes({
        timeline: [
          {
            event: 'cross-referenced',
            source: {
              issue: {
                number: 37677,
                repository_url: 'https://api.github.com/repos/BerriAI/litellm',
                pull_request: { merged_at: null },
              },
            },
          },
        ],
        linkedPr: { state: 'open' },
      }),
    )
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({
      linkedPullRequests: [
        { repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677, state: 'open' },
      ],
    })
    expect(mock.calls.some((c) => c.url.startsWith('/repos/BerriAI/litellm/pulls/37677'))).toBe(true)
  })

  it('marks merged linked PRs without an extra call', async () => {
    const { p, mock } = provider(
      issueRoutes({
        timeline: [
          {
            event: 'cross-referenced',
            source: {
              issue: {
                number: 37677,
                repository_url: 'https://api.github.com/repos/BerriAI/litellm',
                pull_request: { merged_at: '2026-01-01T00:00:00Z' },
              },
            },
          },
        ],
      }),
    )
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({
      linkedPullRequests: [
        { repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677, state: 'merged' },
      ],
    })
    expect(mock.calls.some((c) => c.url.includes('/pulls/37677'))).toBe(false)
  })

  it('rejects an issue target that resolves to a PR (kind mismatch)', async () => {
    const { p } = provider(issueRoutes({ issue: { pull_request: { url: 'x' } } }))
    await expect(p.getSnapshot(issueTarget)).rejects.toThrow(GitHubTargetKindMismatchError)
  })

  it('limits linked PR discovery to the frozen cap', async () => {
    const events = Array.from({ length: 12 }, (_, i) => ({
      event: 'cross-referenced',
      source: {
        issue: {
          number: 1000 + i,
          repository_url: 'https://api.github.com/repos/BerriAI/litellm',
          pull_request: { merged_at: '2026-01-01T00:00:00Z' },
        },
      },
    }))
    const { p } = provider(issueRoutes({ timeline: events }))
    const snapshot = await p.getSnapshot(issueTarget)
    expect(snapshot).toMatchObject({ linkedPullRequests: { length: 8 } })
  })
})
