/**
 * Known OAuth scopes for Creative Pixels MCP account access.
 * Server-side grants must intersect transaction-requested scopes with this list.
 */

export const OAUTH_PIXELS_SCOPE_ALLOWLIST = [
  'pixels:read',
  'pixels:generate',
  'pixels:direct',
] as const

const ALLOWED_SCOPE_SET = new Set<string>(OAUTH_PIXELS_SCOPE_ALLOWLIST)

export function readOAuthScopeStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

/** Keep only scopes both requested on the pending transaction and on the allowlist. */
export function grantableScopesFromTransaction(transactionScopes: string[]): string[] {
  return transactionScopes.filter((scope) => ALLOWED_SCOPE_SET.has(scope))
}