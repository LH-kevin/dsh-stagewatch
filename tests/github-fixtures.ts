/**
 * Minimal GitHub REST fixtures (frozen P2.4) — only the fields StageWatch
 * reads; never copies of real giant payloads.
 */

export interface MockResponse {
  status: number
  body: unknown
  headers?: Record<string, string>
}

export type MockRoute = MockResponse | ((url: URL) => MockResponse)

export interface RecordedCall {
  url: string
  method: string
  authorization: string | null
}

export function createMockFetch(routes: Record<string, MockRoute>): {
  fetchImpl: typeof fetch
  calls: RecordedCall[]
} {
  const calls: RecordedCall[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    const parsed = new URL(url)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    calls.push({
      url: parsed.pathname + parsed.search,
      method,
      authorization: headers.get('authorization'),
    })
    const route = routes[parsed.pathname] ?? routes['*']
    if (route === undefined) {
      throw new Error(`no mock route for ${parsed.pathname}`)
    }
    const response = typeof route === 'function' ? route(parsed) : route
    return new Response(JSON.stringify(response.body), {
      status: response.status,
      headers: response.headers,
    })
  }
  return { fetchImpl, calls }
}

export function jsonHeaders(): Record<string, string> {
  return { 'content-type': 'application/json' }
}

// ── payload builders ────────────────────────────────────────────────────────

export function prPayload(overrides: Record<string, unknown> = {}) {
  return {
    state: 'open',
    merged: false,
    draft: true,
    updated_at: '2026-01-02T03:04:05Z',
    head: { sha: 'abc123def456' },
    user: { login: 'dev-user', type: 'User' },
    requested_reviewers: [{ login: 'alice' }],
    requested_teams: [],
    ...overrides,
  }
}

export function reviewPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    user: { login: 'alice', type: 'User' },
    state: 'APPROVED',
    submitted_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

export function checkRunsPayload(runs: Array<Record<string, unknown>> = [], totalCount?: number) {
  return {
    total_count: totalCount ?? runs.length,
    check_runs: runs.map((run) => ({ status: 'completed', conclusion: 'success', ...run })),
  }
}

export function combinedStatusPayload(state = 'success', totalCount = 1) {
  return { state, total_count: totalCount }
}

export function commentPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    user: { login: 'maint', type: 'User' },
    author_association: 'MEMBER',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    body: 'LGTM',
    html_url: 'https://github.com/BerriAI/litellm/pull/37677#issuecomment-1',
    ...overrides,
  }
}

export function issuePayload(overrides: Record<string, unknown> = {}) {
  return {
    state: 'open',
    updated_at: '2026-01-02T03:04:05Z',
    labels: [{ name: 'bug' }, { name: 'agent' }],
    assignees: [{ login: 'alice' }, { login: 'bob' }],
    user: { login: 'reporter', type: 'User' },
    ...overrides,
  }
}

export function timelinePayload(events: Array<Record<string, unknown>> = []) {
  return events
}

export function crossReferencedEvent(overrides: Record<string, unknown> = {}) {
  return {
    event: 'cross-referenced',
    source: {
      type: 'issue',
      issue: {
        number: 37677,
        repository_url: 'https://api.github.com/repos/BerriAI/litellm',
        pull_request: { merged_at: null },
      },
    },
    ...overrides,
  }
}
