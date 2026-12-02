import {
  mapConsentContextError,
  mapConsentDecisionError,
  OAUTH_CONSENT_SESSION_RETRY,
} from './oauth-consent-errors'

export interface OAuthConsentContext {
  txId: string
  clientId: string
  clientName: string
  redirectHost: string
  scopes: string[]
  resource: string
  expiresAtMs: number
}

export interface ConnectedAppGrant {
  grantId: string
  clientId: string
  clientName: string
  scopes: string[]
  createdAtMs: number
  revokedAtMs?: number
}

const GRANTS_LOAD_ERROR =
  'Unable to load connected AI applications. Sign out and try again, or refresh the page.'
export const OAUTH_REVOKE_SESSION_ERROR =
  'Your session has expired. Sign in again before revoking access.'

export type Decision = 'approve' | 'deny'

async function fetchConsentContext(
  txId: string,
  token: string,
): Promise<{ context: OAuthConsentContext | null; error: string | null }> {
  const res = await fetch(`/api/oauth-consent-context?tx=${encodeURIComponent(txId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
  })
  if (res.ok) return { context: (await res.json()) as OAuthConsentContext, error: null }
  return { context: null, error: mapConsentContextError(res.status) }
}

async function fetchConnectedGrants(
  token: string,
): Promise<{ grants: ConnectedAppGrant[]; error: string | null }> {
  const res = await fetch('/api/oauth-connections', {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
  })
  if (!res.ok) {
    return { grants: [], error: GRANTS_LOAD_ERROR }
  }
  const data = (await res.json()) as { grants?: ConnectedAppGrant[] }
  return { grants: (data.grants ?? []).filter((g) => !g.revokedAtMs), error: null }
}

export async function fetchInitialOAuthState(
  txId: string,
  getAccessToken: () => Promise<string | null>,
): Promise<{
  context: OAuthConsentContext | null
  grants: ConnectedAppGrant[]
  grantsError: string | null
  error: string | null
}> {
  let token: string | null
  try {
    token = await getAccessToken()
  } catch {
    return {
      context: null,
      grants: [],
      grantsError: null,
      error: OAUTH_CONSENT_SESSION_RETRY,
    }
  }
  if (!token) {
    return {
      context: null,
      grants: [],
      grantsError: null,
      error: OAUTH_CONSENT_SESSION_RETRY,
    }
  }

  const [consentSettled, grantsSettled] = await Promise.allSettled([
    txId ? fetchConsentContext(txId, token) : Promise.resolve({ context: null, error: null }),
    fetchConnectedGrants(token),
  ])

  let context: OAuthConsentContext | null = null
  let error: string | null = null
  let grants: ConnectedAppGrant[] = []
  let grantsError: string | null = null

  if (consentSettled.status === 'fulfilled') {
    context = consentSettled.value.context
    error = consentSettled.value.error
  } else {
    error = 'Unable to load authorization request details.'
  }

  if (grantsSettled.status === 'fulfilled') {
    grants = grantsSettled.value.grants
    grantsError = grantsSettled.value.error
  } else {
    grantsError = GRANTS_LOAD_ERROR
  }

  return { context, grants, grantsError, error }
}

function consentSessionStillMatches(
  submitEpoch: number,
  submitAccountKey: string | undefined,
  submitTxId: string,
  sessionEpoch: { current: number },
  accountKeyRef: { current: string | undefined },
  txIdRef: { current: string },
  isMounted: { current: boolean },
): boolean {
  return (
    isMounted.current &&
    submitEpoch === sessionEpoch.current &&
    submitAccountKey === accountKeyRef.current &&
    submitTxId === txIdRef.current
  )
}

async function postConsentDecision(
  token: string,
  txId: string,
  decision: Decision,
): Promise<{ redirectUrl?: string; error?: string }> {
  const res = await fetch('/api/oauth-consent-decision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ txId, decision }),
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
  })
  if (!res.ok) {
    return { error: mapConsentDecisionError(res.status) }
  }
  return (await res.json()) as { redirectUrl?: string }
}

export async function executeConsentDecisionSubmit(args: {
  decision: Decision
  txId: string
  getAccessToken: () => Promise<string | null>
  submitEpoch: number
  submitAccountKey: string | undefined
  submitTxId: string
  sessionEpoch: { current: number }
  accountKeyRef: { current: string | undefined }
  txIdRef: { current: string }
  isMounted: { current: boolean }
  onNavigate: (url: string) => void
}): Promise<{ accepted: boolean; userError: string | null }> {
  let token: string | null
  try {
    token = await args.getAccessToken()
  } catch {
    return { accepted: false, userError: OAUTH_CONSENT_SESSION_RETRY }
  }
  if (!token) {
    return { accepted: false, userError: OAUTH_CONSENT_SESSION_RETRY }
  }
  const result = await postConsentDecision(token, args.txId, args.decision)
  if (result.error) return { accepted: false, userError: result.error }
  if (
    result.redirectUrl &&
    consentSessionStillMatches(
      args.submitEpoch,
      args.submitAccountKey,
      args.submitTxId,
      args.sessionEpoch,
      args.accountKeyRef,
      args.txIdRef,
      args.isMounted,
    )
  ) {
    args.onNavigate(result.redirectUrl)
  }
  return { accepted: true, userError: null }
}

export async function revokeOAuthConnectionGrant(
  grantId: string,
  getAccessToken: () => Promise<string | null>,
): Promise<{ ok: true } | { ok: false; userError: string }> {
  let token: string | null
  try {
    token = await getAccessToken()
  } catch {
    return { ok: false, userError: OAUTH_REVOKE_SESSION_ERROR }
  }
  if (!token) {
    return { ok: false, userError: OAUTH_REVOKE_SESSION_ERROR }
  }
  try {
    const res = await fetch(`/api/oauth-connections?grantId=${encodeURIComponent(grantId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
    })
    if (res.ok) return { ok: true }
    return { ok: false, userError: 'Unable to revoke application access.' }
  } catch {
    return { ok: false, userError: 'Network error while revoking access. Please try again.' }
  }
}