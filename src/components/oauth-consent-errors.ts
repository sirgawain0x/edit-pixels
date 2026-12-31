export const OAUTH_CONSENT_SESSION_RETRY =
  'Your session expired. Sign in again to continue this authorization request.'
export const OAUTH_CONSENT_DEAD_TX =
  'This authorization request has expired or was already used. Restart connecting from your AI app.'

function isDeadOAuthTxStatus(status: number): boolean {
  return status === 404 || status === 410
}

export function mapConsentContextError(status: number): string {
  if (status === 401) return OAUTH_CONSENT_SESSION_RETRY
  if (isDeadOAuthTxStatus(status)) return OAUTH_CONSENT_DEAD_TX
  return 'Unable to load authorization request details.'
}

export function mapConsentDecisionError(status: number): string {
  if (status === 401) return OAUTH_CONSENT_SESSION_RETRY
  if (isDeadOAuthTxStatus(status)) return OAUTH_CONSENT_DEAD_TX
  return 'Unable to complete authorization. Restart the connection flow from your AI app.'
}

export function isOAuthConsentSessionRetryError(error: string | null): boolean {
  return error === OAUTH_CONSENT_SESSION_RETRY
}