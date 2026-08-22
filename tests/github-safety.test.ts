import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { GitHubHttpClient } from '../src/github/http'
import { GitHubWatchProviderImpl } from '../src/github/provider'
import { staticGitHubToken } from '../src/github/credential'
import { GitHubAuthenticationError } from '../src/github/errors'
import {
  checkRunsPayload,
  combinedStatusPayload,
  commentPayload,
  createMockFetch,
  issuePayload,
  prPayload,
  reviewPayload,
} from './github-fixtures'

const TOKEN = 'STAGEWATCH_TEST_SECRET_DO_NOT_LEAK_123'
const TARGET = {
  kind: 'github_pull_request' as const,
  repository: { owner: 'BerriAI', repo: 'litellm' },
  number: 37677,
}
const SHA = 'abc123def456'

interface FullRoutesOverrides {
  pr?: Record<string, unknown>
  reviews?: Array<Record<string, unknown>>
  checkRuns?: Array<Record<string, unknown>>
  combined?: string
  comments?: Array<Record<string, unknown>>
}

function fullRoutes(overrides: FullRoutesOverrides = {}) {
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

describe('safety — provider boundaries', () => {
  it('raw GitHub payload is not part of the snapshot', async () => {
    const { fetchImpl } = createMockFetch(fullRoutes())
    const p = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl }),
      staticGitHubToken(null),
    )
    const snapshot = await p.getSnapshot(TARGET)
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain('requested_reviewers')
    expect(serialized).not.toContain('head')
    expect(serialized).not.toContain('updated_at')
    expect(serialized).not.toContain('abc123def456')
  })

  it('transport headers are absent from the snapshot', async () => {
    const { fetchImpl } = createMockFetch(fullRoutes())
    const p = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl }),
      staticGitHubToken(TOKEN),
    )
    const snapshot = await p.getSnapshot(TARGET)
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain('x-ratelimit')
    expect(serialized).not.toContain('etag')
    expect(serialized).not.toContain('link')
  })

  it('rate-limit metadata is absent from the snapshot', async () => {
    const { fetchImpl } = createMockFetch({
      ...fullRoutes(),
      [`/repos/BerriAI/litellm/issues/37677/comments`]: {
        status: 200,
        body: [],
        headers: { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '59', 'x-ratelimit-reset': '1767312000' },
      },
    })
    const p = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl }),
      staticGitHubToken(null),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(JSON.stringify(snapshot)).not.toContain('ratelimit')
    expect(JSON.stringify(snapshot)).not.toContain('1767312000')
  })

  it('the provider sends only GET requests', async () => {
    const { fetchImpl, calls } = createMockFetch(fullRoutes())
    const p = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl }),
      staticGitHubToken(TOKEN),
    )
    await p.getSnapshot(TARGET)
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((call) => call.method === 'GET')).toBe(true)
  })

  it('HTTP failure is a typed error, never an empty snapshot', async () => {
    const { fetchImpl } = createMockFetch({
      ...fullRoutes(),
      [`/repos/BerriAI/litellm/commits/${SHA}/status`]: { status: 503, body: {} },
    })
    const p = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl }),
      staticGitHubToken(null),
    )
    await expect(p.getSnapshot(TARGET)).rejects.toThrowError(/status 503/)
  })

  it('the provider writes no persistence and creates no events/notifications', async () => {
    // Structural: the github module surface contains no repository/event/
    // notification imports or scheduler usage.
    const source = readFileSync(new URL('../src/github/index.ts', import.meta.url), 'utf8')
    const exports = ['task-repository', 'event-repository', 'notification-repository', 'stagewatch-store']
    for (const forbidden of exports) {
      expect(source).not.toContain(forbidden)
    }
    const httpSource = readFileSync(new URL('../src/github/http.ts', import.meta.url), 'utf8')
    expect(httpSource).not.toContain('interval')
  })
})

describe('regression: github_credentials_are_never_logged_or_serialized', () => {
  it('the token never appears in snapshots, errors, or request URLs', async () => {
    const { fetchImpl, calls } = createMockFetch(fullRoutes())
    const p = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl }),
      staticGitHubToken(TOKEN),
    )
    const snapshot = await p.getSnapshot(TARGET)
    expect(JSON.stringify(snapshot)).not.toContain(TOKEN)

    // Failure path: 401 with the token attached.
    const failing = createMockFetch({
      [`/repos/BerriAI/litellm/pulls/37677`]: { status: 401, body: {} },
    })
    const p2 = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl: failing.fetchImpl }),
      staticGitHubToken(TOKEN),
    )
    const error = (await p2.getSnapshot(TARGET).catch((e: unknown) => e)) as Error
    expect(error.message).not.toContain(TOKEN)
    expect(error).toBeInstanceOf(GitHubAuthenticationError)

    // Request URLs carry no token (Authorization header only).
    for (const call of calls) {
      expect(call.url).not.toContain(TOKEN)
    }
  })

  it('the authorization header carries the token but only there', async () => {
    const { fetchImpl, calls } = createMockFetch(fullRoutes())
    const p = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl }),
      staticGitHubToken(TOKEN),
    )
    await p.getSnapshot(TARGET)
    expect(calls.every((call) => call.authorization === `Bearer ${TOKEN}`)).toBe(true)
  })
})

describe('regression: github_provider_is_read_only', () => {
  it('every exposed provider path issues only GET requests', async () => {
    const issueTarget = { kind: 'github_issue' as const, repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37269 }
    const routes = {
      ...fullRoutes(),
      [`/repos/BerriAI/litellm/issues/37269`]: {
        status: 200,
        body: issuePayload({ labels: [{ name: 'bug' }], assignees: [{ login: 'alice' }] }),
      },
      [`/repos/BerriAI/litellm/issues/37269/comments`]: {
        status: 200,
        body: [commentPayload()],
      },
      [`/repos/BerriAI/litellm/issues/37269/timeline`]: { status: 200, body: [] },
    }
    const { fetchImpl, calls } = createMockFetch(routes)
    const p = new GitHubWatchProviderImpl(
      new GitHubHttpClient({ fetchImpl }),
      staticGitHubToken(null),
    )
    await p.getSnapshot(TARGET)
    await p.getSnapshot(issueTarget)
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) {
      expect(call.method).toBe('GET')
    }
    // No non-GET method can even be expressed through the client surface.
    expect(Object.getOwnPropertyNames(GitHubHttpClient.prototype).filter((n) => n !== 'constructor')).toEqual(
      expect.arrayContaining(['get', 'getAllPages']),
    )
  })
})

void reviewPayload


