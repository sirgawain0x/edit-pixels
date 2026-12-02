const OAUTH_NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
}

/** Safe OAuth transaction and grant identifiers (no path segments or traversal). */
const OAUTH_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

function decodeOAuthIdCandidate(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let candidate = trimmed
  if (trimmed.includes('%')) {
    try {
      candidate = decodeURIComponent(trimmed)
    } catch {
      return null
    }
  }
  if (!OAUTH_ID_PATTERN.test(candidate)) return null
  return candidate
}

export function parseOAuthId(raw: string | null | undefined): string | null {
  if (raw == null) return null
  return decodeOAuthIdCandidate(raw)
}

export function oauthIdErrorResponse(fieldName: 'authorization transaction id' | 'grantId'): Response {
  const message =
    fieldName === 'grantId'
      ? 'Missing or invalid grantId'
      : 'Missing or invalid authorization transaction id'
  return Response.json({ error: message }, { status: 400, headers: OAUTH_NO_STORE_HEADERS })
}