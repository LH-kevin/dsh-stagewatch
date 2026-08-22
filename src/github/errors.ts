/**
 * GitHub provider error family (frozen P2.4).
 *
 * P2.5 depends on being able to tell "remote failure" from "valid snapshot":
 * every failure is a typed GitHubProviderError subclass; a snapshot is NEVER
 * returned for a failed fetch. Error messages never contain the credential.
 */
export class GitHubProviderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** 401 — the credential is missing or rejected. */
export class GitHubAuthenticationError extends GitHubProviderError {}

/** 403 without rate-limit indicators — the credential lacks access. */
export class GitHubAuthorizationError extends GitHubProviderError {}

/** 429 or a rate-limited 403 — carries parsed rate-limit metadata. */
export class GitHubRateLimitError extends GitHubProviderError {
  readonly limit: number | undefined
  readonly remaining: number | undefined
  readonly resetAt: string | undefined
  readonly retryAfterSeconds: number | undefined
  constructor(
    message: string,
    metadata: {
      limit?: number
      remaining?: number
      resetAt?: string
      retryAfterSeconds?: number
    } = {},
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.limit = metadata.limit
    this.remaining = metadata.remaining
    this.resetAt = metadata.resetAt
    this.retryAfterSeconds = metadata.retryAfterSeconds
  }
}

/**
 * 404 — the provider could NOT obtain the target this time. It is NEVER
 * interpreted as "PR closed" or "Issue deleted"; possible causes include a
 * private repository, insufficient token scope, or a genuinely missing target.
 */
export class GitHubNotFoundError extends GitHubProviderError {}

/** Fetch-level network failure (DNS, connection, TLS). */
export class GitHubNetworkError extends GitHubProviderError {}

/** The request exceeded the frozen timeout budget. */
export class GitHubTimeoutError extends GitHubProviderError {}

/** 5xx — GitHub-side failure; never a semantic repository change. */
export class GitHubServerError extends GitHubProviderError {
  readonly status: number
  constructor(status: number, message: string, options?: ErrorOptions) {
    super(message, options)
    this.status = status
  }
}

/** Unexpected status, malformed response envelope, or pagination overflow. */
export class GitHubProtocolError extends GitHubProviderError {}

/** The payload failed the boundary zod DTO validation or JSON parse. */
export class GitHubInvalidPayloadError extends GitHubProviderError {}

/** The target resolved to the wrong kind (issue target that is a PR). */
export class GitHubTargetKindMismatchError extends GitHubProviderError {}
