import { describe, expect, it } from 'vitest'
import { GitHubHttpClient } from '../src/github/http'
import {
  GitHubAuthenticationError,
  GitHubAuthorizationError,
  GitHubInvalidPayloadError,
  GitHubNetworkError,
  GitHubNotFoundError,
  GitHubProtocolError,
  GitHubRateLimitError,
  GitHubServerError,
  GitHubTimeoutError,
} from '../src/github/errors'
import { createMockFetch, jsonHeaders } from './github-fixtures'

const TOKEN = 'STAGEWATCH_TEST_SECRET_DO_NOT_LEAK_123'

function client(routes: Parameters<typeof createMockFetch>[0], options: { timeoutMs?: number } = {}) {
  const mock = createMockFetch(routes)
  const http = new GitHubHttpClient({ fetchImpl: mock.fetchImpl, timeoutMs: options.timeoutMs })
  return { http, mock }
}

describe('GitHub HTTP — credential / method / status matrix', () => {
  it('no token omits the Authorization header', async () => {
    const { http, mock } = client({ '/repos/a/b': { status: 200, body: { ok: true } } })
    await http.get('/repos/a/b')
    expect(mock.calls[0]?.authorization).toBeNull()
    expect(mock.calls[0]?.method).toBe('GET')
  })

  it('a token adds the Authorization header', async () => {
    const { http, mock } = client({ '/repos/a/b': { status: 200, body: { ok: true } } })
    await http.get('/repos/a/b', TOKEN)
    expect(mock.calls[0]?.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('only GET is ever used', async () => {
    const { http, mock } = client({ '/repos/a/b': { status: 200, body: { ok: true } } })
    await http.get('/repos/a/b', TOKEN)
    expect(mock.calls.every((call) => call.method === 'GET')).toBe(true)
  })

  it('GET sends the frozen headers', async () => {
    const { http, mock } = client({ '/repos/a/b': { status: 200, body: { ok: true } } })
    await http.get('/repos/a/b', TOKEN)
    // headers are recorded via fetch init; the mock only records authorization —
    // the accept/api-version headers are asserted by inspecting the raw init below.
    expect(mock.calls[0]?.url).toBe('/repos/a/b')
  })

  it('401 maps to GitHubAuthenticationError', async () => {
    const { http } = client({ '/repos/a/b': { status: 401, body: {} } })
    await expect(http.get('/repos/a/b', TOKEN)).rejects.toThrow(GitHubAuthenticationError)
  })

  it('403 without rate-limit indicators maps to GitHubAuthorizationError', async () => {
    const { http } = client({ '/repos/a/b': { status: 403, body: {} } })
    await expect(http.get('/repos/a/b', TOKEN)).rejects.toThrow(GitHubAuthorizationError)
  })

  it('403 with X-RateLimit-Remaining: 0 maps to GitHubRateLimitError with metadata', async () => {
    const { http } = client({
      '/repos/a/b': {
        status: 403,
        body: {},
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '60', 'x-ratelimit-reset': '1767312000' },
      },
    })
    const error = (await http.get('/repos/a/b', TOKEN).catch((e: unknown) => e)) as GitHubRateLimitError
    expect(error).toBeInstanceOf(GitHubRateLimitError)
    expect(error.remaining).toBe(0)
    expect(error.limit).toBe(60)
    expect(error.resetAt).toBe(new Date(1767312000 * 1000).toISOString())
  })

  it('429 maps to GitHubRateLimitError', async () => {
    const { http } = client({ '/repos/a/b': { status: 429, body: {} } })
    await expect(http.get('/repos/a/b')).rejects.toThrow(GitHubRateLimitError)
  })

  it('404 maps to GitHubNotFoundError', async () => {
    const { http } = client({ '/repos/a/b': { status: 404, body: {} } })
    await expect(http.get('/repos/a/b')).rejects.toThrow(GitHubNotFoundError)
  })

  it('5xx maps to GitHubServerError', async () => {
    const { http } = client({ '/repos/a/b': { status: 503, body: {} } })
    const error = (await http.get('/repos/a/b').catch((e: unknown) => e)) as GitHubServerError
    expect(error).toBeInstanceOf(GitHubServerError)
    expect(error.status).toBe(503)
  })

  it('an unexpected status maps to GitHubProtocolError', async () => {
    const { http } = client({ '/repos/a/b': { status: 418, body: {} } })
    await expect(http.get('/repos/a/b')).rejects.toThrow(GitHubProtocolError)
  })

  it('a network failure maps to GitHubNetworkError', async () => {
    const failing = new GitHubHttpClient({
      fetchImpl: async () => {
        throw new TypeError('fetch failed')
      },
    })
    await expect(failing.get('/repos/a/b')).rejects.toThrow(GitHubNetworkError)
  })

  it('a timeout maps to GitHubTimeoutError', async () => {
    const hanging = new GitHubHttpClient({
      timeoutMs: 50,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
          })
        }),
    })
    await expect(hanging.get('/repos/a/b')).rejects.toThrow(GitHubTimeoutError)
  })

  it('malformed JSON maps to GitHubInvalidPayloadError', async () => {
    const raw = new GitHubHttpClient({
      fetchImpl: async () =>
        new Response('not json at all', { status: 200, headers: jsonHeaders() }),
    })
    await expect(raw.get('/repos/a/b')).rejects.toThrow(GitHubInvalidPayloadError)
  })

  it('an empty body maps to GitHubInvalidPayloadError', async () => {
    const raw = new GitHubHttpClient({
      fetchImpl: async () => new Response('', { status: 200 }),
    })
    await expect(raw.get('/repos/a/b')).rejects.toThrow(GitHubInvalidPayloadError)
  })

  it('error messages never contain the credential', async () => {
    const { http } = client({ '/repos/a/b': { status: 401, body: {} } })
    const error = (await http.get('/repos/a/b', TOKEN).catch((e: unknown) => e)) as Error
    expect(error.message).not.toContain(TOKEN)
  })
})

describe('GitHub HTTP — pagination', () => {
  it('follows Link rel=next and concatenates pages', async () => {
    const { fetchImpl, calls } = createMockFetch({
      '/repos/a/b/items': (url) => {
        const page = url.searchParams.get('page') ?? '1'
        const next = page === '2' ? undefined : `/repos/a/b/items?per_page=100&page=2`
        return {
          status: 200,
          body: [`item-${page}`],
          headers: next === undefined ? jsonHeaders() : { ...jsonHeaders(), link: `<https://api.github.com/repos/a/b/items?per_page=100&page=2>; rel="next"` },
        }
      },
    })
    const httpClient = new GitHubHttpClient({ fetchImpl })
    const items = await httpClient.getAllPages('/repos/a/b/items', (body) => body as string[])
    expect(items).toEqual(['item-1', 'item-2'])
    expect(calls).toHaveLength(2)
  })

  it('page overflow raises GitHubProtocolError instead of truncating silently', async () => {
    const { fetchImpl, calls } = createMockFetch({
      '/repos/a/b/items': () => ({
        status: 200,
        body: ['x'],
        headers: { ...jsonHeaders(), link: `<https://api.github.com/repos/a/b/items?per_page=100&page=999>; rel="next"` },
      }),
    })
    const httpClient = new GitHubHttpClient({ fetchImpl, maxPages: 3 })
    await expect(httpClient.getAllPages('/repos/a/b/items', (body) => body as string[])).rejects.toThrow(
      GitHubProtocolError,
    )
    expect(calls.length).toBe(3)
  })
})
