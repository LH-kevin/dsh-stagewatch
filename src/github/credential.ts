import { credentialRef, type CredentialProvider, type ResolvedCredential } from '@deepseek-ai/dsh-credentials'

/**
 * GitHub credential boundary (frozen P2.4).
 *
 * Harness credential API → small adapter → `string | null` → HTTP client.
 * The adapter is the ONLY place that touches ctx.credentials for tokens:
 *   - token is OPTIONAL: null means unauthenticated public access.
 *   - the value never enters models, storage, snapshots, logs, or errors.
 *   - no plaintext token file, no .env reading, no shell-env poking.
 */
export const GITHUB_TOKEN_REF = 'GITHUB_TOKEN'

export interface GitHubCredentialProvider {
  /** The GitHub token, or null when none is configured. */
  token(): Promise<string | null>
}

/** Build an adapter from a resolver (e.g. `(ref) => ctx.credentials.resolve(ref)`). */
export function createGitHubCredentialProvider(
  resolve: (ref: ReturnType<typeof credentialRef>) => Promise<ResolvedCredential | undefined>,
): GitHubCredentialProvider {
  return {
    async token() {
      const hit = await resolve(credentialRef(GITHUB_TOKEN_REF))
      return hit?.value ?? null
    },
  }
}

/** Adapter bound to a Harness context (wired by the plugin in P2.5+). */
export function githubCredentialFromContext(ctx: {
  credentials: CredentialProvider
}): GitHubCredentialProvider {
  return createGitHubCredentialProvider((ref) => ctx.credentials.resolve(ref))
}

/** Adapter for tests / non-harness callers. */
export function staticGitHubToken(token: string | null): GitHubCredentialProvider {
  return { token: async () => token }
}
