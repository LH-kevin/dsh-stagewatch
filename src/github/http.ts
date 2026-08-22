import {
  GitHubAuthenticationError,
  GitHubAuthorizationError,
  GitHubInvalidPayloadError,
  GitHubNetworkError,
  GitHubNotFoundError,
  GitHubProtocolError,
  GitHubProviderError,
  GitHubRateLimitError,
  GitHubServerError,
  GitHubTimeoutError,
} from './errors.js'

/**
 * Read-only GitHub REST client (frozen P2.4).
 *
 * Read-only boundary: the client exposes ONLY `get` / `getAllPages`; every
 * request is a `GET`. There is no generic `request(method, ...)` — a mutation
 * verb cannot be expressed through this client.
 *
 * Contract:
 *   - base: `https://api.github.com` (override for tests)
 *   - headers: `Accept: application/vnd.github+json`,
 *     `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: dsh-stagewatch/…`,
 *     `Authorization: Bearer <token>` only when a token is supplied.
 *   - timeout: `AbortSignal.timeout(timeoutMs)` (default 15_000 ms).
 *   - pagination: follows `Link: rel="next"` with `per_page=100`, bounded by
 *     `maxPages` (default 10); overflow is a GitHubProtocolError — truncated
 *     data is never presented as a complete snapshot.
 */

export const GITHUB_API_BASE = 'https://api.github.com'
export const GITHUB_API_VERSION = '2022-11-28'
export const DEFAULT_TIMEOUT_MS = 15_000
export const DEFAULT_MAX_PAGES = 10
export const DEFAULT_PER_PAGE = 100
export const MAX_PAGE_OVERFLOW = 'pagination exceeded the frozen page cap'

export interface GitHubHttpOptions {
  baseUrl?: string
  timeoutMs?: number
  maxPages?: number
  fetchImpl?: typeof fetch
  userAgent?: string
}

interface RateLimitMetadata {
  limit?: number
  remaining?: number
  resetAt?: string
  retryAfterSeconds?: number
}

function rateLimitMetadata(headers: Headers): RateLimitMetadata {
  const parse = (name: string): number | undefined => {
    const raw = headers.get(name)
    if (raw === null || raw === '') return undefined
    const value = Number(raw)
    return Number.isSafeInteger(value) ? value : undefined
  }
  const resetRaw = headers.get('x-ratelimit-reset')
  const resetAt =
    resetRaw !== null && /^\d+$/.test(resetRaw)
      ? new Date(Number(resetRaw) * 1000).toISOString()
      : undefined
  return {
    limit: parse('x-ratelimit-limit'),
    remaining: parse('x-ratelimit-remaining'),
    resetAt,
    retryAfterSeconds: parse('retry-after'),
  }
}

export class GitHubHttpClient {
  private readonly baseUrl: string
  private readonly timeoutMs: number
  private readonly maxPages: number
  private readonly fetchImpl: typeof fetch
  private readonly userAgent: string

  constructor(options: GitHubHttpOptions = {}) {
    this.baseUrl = options.baseUrl ?? GITHUB_API_BASE
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.maxPages = options.maxPages ?? DEFAULT_MAX_PAGES
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args))
    this.userAgent = options.userAgent ?? 'dsh-stagewatch/0.1.0-mvp.0'
  }

  private headers(token: string | null | undefined): Record<string, string> {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': GITHUB_API_VERSION,
      'user-agent': this.userAgent,
    }
    if (token !== null && token !== undefined && token !== '') {
      headers.authorization = `Bearer ${token}`
    }
    return headers
  }

  /** One GET; returns the parsed JSON body (unknown — DTO validation is the caller's). */
  async get<T = unknown>(path: string, token?: string | null): Promise<T> {
    const response = await this.perform(path, token)
    return this.parseBody(response)
  }

  /** GET all pages of a paginated endpoint; item extraction is per-endpoint. */
  async getAllPages<T>(
    path: string,
    extract: (body: unknown) => readonly T[],
    token?: string | null,
  ): Promise<T[]> {
    const items: T[] = []
    let currentPath = `${path}${path.includes('?') ? '&' : '?'}per_page=${DEFAULT_PER_PAGE}`
    let pages = 0
    while (true) {
      pages += 1
      if (pages > this.maxPages) {
        throw new GitHubProtocolError(MAX_PAGE_OVERFLOW)
      }
      const response = await this.perform(currentPath, token)
      const body = await this.parseBody<unknown>(response)
      items.push(...extract(body))
      const next = parseNextLink(response.headers)
      if (next === null) return items
      currentPath = new URL(next).pathname + new URL(next).search
    }
  }

  private async perform(path: string, token?: string | null): Promise<Response> {
    const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: this.headers(token),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      throw this.mapFetchFailure(error)
    }
    this.classifyStatus(response)
    return response
  }

  private classifyStatus(response: Response): void {
    const status = response.status
    if (status === 200) return
    const safe = `github request failed with status ${status}`
    if (status === 401) throw new GitHubAuthenticationError(safe)
    if (status === 403) {
      const metadata = rateLimitMetadata(response.headers)
      const rateLimited =
        metadata.remaining === 0 || metadata.retryAfterSeconds !== undefined
      if (rateLimited) throw new GitHubRateLimitError('github rate limit exceeded', metadata)
      throw new GitHubAuthorizationError(safe)
    }
    if (status === 404) throw new GitHubNotFoundError(safe)
    if (status === 429) {
      throw new GitHubRateLimitError(
        'github rate limit exceeded',
        rateLimitMetadata(response.headers),
      )
    }
    if (status >= 500 && status <= 599) throw new GitHubServerError(status, safe)
    throw new GitHubProtocolError(safe)
  }

  private async parseBody<T>(response: Response): Promise<T> {
    let text: string
    try {
      text = await response.text()
    } catch (error) {
      throw new GitHubNetworkError('github response body read failed', { cause: error })
    }
    if (text === '') throw new GitHubInvalidPayloadError('github returned an empty body')
    try {
      return JSON.parse(text) as T
    } catch (error) {
      throw new GitHubInvalidPayloadError('github returned malformed JSON', { cause: error })
    }
  }

  private mapFetchFailure(error: unknown): GitHubProviderError {
    if (error instanceof GitHubProviderError) return error
    const name = error instanceof Error ? error.name : ''
    if (name === 'TimeoutError' || (error instanceof Error && error.message.includes('abort'))) {
      return new GitHubTimeoutError(`github request timed out after ${this.timeoutMs}ms`, {
        cause: error,
      })
    }
    return new GitHubNetworkError('github network request failed', { cause: error })
  }
}

function parseNextLink(headers: Headers): string | null {
  const link = headers.get('link')
  if (link === null) return null
  for (const part of link.split(',')) {
    const [urlPart, relPart] = part.split(';').map((s) => s.trim())
    if (urlPart === undefined || relPart === undefined) continue
    if (relPart.includes('rel="next"')) {
      return urlPart.slice(1, -1)
    }
  }
  return null
}
