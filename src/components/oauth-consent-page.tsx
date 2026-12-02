import { useEffect, useRef, useState } from 'react'
import { PixelsLogo } from '@/components/brand/pixels-logo'
import { Button } from '@/components/ui/button'
import { useWalletContext } from '@/context/wallet-context'

interface OAuthConsentContext {
  txId: string
  clientId: string
  clientName: string
  redirectHost: string
  scopes: string[]
  resource: string
  expiresAtMs: number
}

interface ConnectedAppGrant {
  grantId: string
  clientId: string
  clientName: string
  scopes: string[]
  createdAtMs: number
  revokedAtMs?: number
}

const SCOPE_DESCRIPTIONS: Record<string, string> = {
  'pixels:read': 'View capabilities, compute estimates, and status of your render jobs',
  'pixels:generate': 'Generate preview clips and HD video clips on your behalf',
  'pixels:direct': 'Run Creative Director multi-scene productions on your behalf',
}

type Decision = 'approve' | 'deny'

const GRANTS_LOAD_ERROR =
  'Unable to load connected AI applications. Sign out and try again, or refresh the page.'
const SESSION_EXPIRED_ERROR = 'Your session has expired. Sign out and sign in again to continue.'

export const OAUTH_CONSENT_SESSION_RETRY =
  'Your session expired. Sign in again to continue this authorization request.'
export const OAUTH_CONSENT_DEAD_TX =
  'This authorization request has expired or was already used. Restart connecting from your AI app.'

function isDeadOAuthTxStatus(status: number): boolean {
  return status === 404 || status === 410
}

function mapConsentContextError(status: number): string {
  if (status === 401) return OAUTH_CONSENT_SESSION_RETRY
  if (isDeadOAuthTxStatus(status)) return OAUTH_CONSENT_DEAD_TX
  return 'Unable to load authorization request details.'
}

function mapConsentDecisionError(status: number): string {
  if (status === 401) return OAUTH_CONSENT_SESSION_RETRY
  if (isDeadOAuthTxStatus(status)) return OAUTH_CONSENT_DEAD_TX
  return 'Unable to complete authorization. Restart the connection flow from your AI app.'
}

async function fetchConsentContext(
  txId: string,
  token: string,
): Promise<{ context: OAuthConsentContext | null; error: string | null }> {
  const res = await fetch(`/api/oauth-consent-context?tx=${encodeURIComponent(txId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'omit',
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
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
  if (!res.ok) {
    return { grants: [], error: GRANTS_LOAD_ERROR }
  }
  const data = (await res.json()) as { grants?: ConnectedAppGrant[] }
  return { grants: (data.grants ?? []).filter((g) => !g.revokedAtMs), error: null }
}

async function fetchInitialOAuthState(
  txId: string,
  getAccessToken: () => Promise<string | null>,
): Promise<{
  context: OAuthConsentContext | null
  grants: ConnectedAppGrant[]
  grantsError: string | null
  error: string | null
}> {
  const token = await getAccessToken()
  if (!token) {
    return {
      context: null,
      grants: [],
      grantsError: null,
      error: SESSION_EXPIRED_ERROR,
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

function ScopePermissionList({ scopes }: { scopes: string[] }) {
  return (
    <div className="space-y-2 rounded-lg bg-muted/40 p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Requested permissions
      </p>
      <ul className="space-y-2 text-sm">
        {scopes.map((scope) => (
          <li key={scope} className="flex flex-col">
            <span className="font-mono text-xs text-foreground">{scope}</span>
            <span className="text-muted-foreground">{SCOPE_DESCRIPTIONS[scope] ?? scope}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ConsentRequestCard({
  loading,
  context,
  identity,
  pending,
  onDecision,
}: {
  loading: boolean
  context: OAuthConsentContext | null
  identity?: string
  pending: Decision | null
  onDecision: (decision: Decision) => void
}) {
  if (loading) {
    return (
      <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6">
        <p role="status">Loading application permissions…</p>
      </section>
    )
  }
  if (!context) return null

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Connect {context.clientName}</h1>
        <p className="text-sm text-muted-foreground">
          This application will redirect to{' '}
          <span className="font-mono text-foreground">{context.redirectHost}</span>.
        </p>
      </div>
      {identity ? (
        <p className="break-all text-xs text-muted-foreground">Signed in as {identity}</p>
      ) : null}
      <ScopePermissionList scopes={context.scopes} />
      <div className="flex gap-3">
        <Button disabled={pending !== null} onClick={() => onDecision('approve')}>
          {pending === 'approve' ? 'Approving…' : 'Approve access'}
        </Button>
        <Button variant="outline" disabled={pending !== null} onClick={() => onDecision('deny')}>
          {pending === 'deny' ? 'Denying…' : 'Deny'}
        </Button>
      </div>
    </section>
  )
}

function ConnectedAppsCard({
  grants,
  grantsError,
  revokingId,
  signOutDisabled,
  onRevoke,
  onSignOut,
}: {
  grants: ConnectedAppGrant[]
  grantsError: string | null
  revokingId: string | null
  signOutDisabled: boolean
  onRevoke: (grantId: string) => void
  onSignOut: () => void
}) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Connected AI Applications</h2>
        <Button variant="ghost" size="sm" disabled={signOutDisabled} onClick={onSignOut}>
          Sign out
        </Button>
      </div>
      {grantsError ? (
        <p role="alert" className="text-sm text-destructive">
          {grantsError}
        </p>
      ) : grants.length === 0 ? (
        <p className="text-sm text-muted-foreground">No connected AI applications yet.</p>
      ) : (
        <ul className="space-y-3">
          {grants.map((grant) => (
            <li
              key={grant.grantId}
              className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{grant.clientName}</p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {grant.scopes.join(' ')}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={revokingId === grant.grantId}
                onClick={() => onRevoke(grant.grantId)}
              >
                {revokingId === grant.grantId ? 'Revoking…' : 'Revoke'}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function SignInPrompt({ onConnect }: { onConnect: () => void }) {
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6">
      <h1 className="text-xl font-semibold">Sign in to Creative Pixels</h1>
      <p className="text-sm text-muted-foreground">
        Sign in with your existing Pixels account to review and approve AI application access.
      </p>
      <Button onClick={onConnect}>Sign in to continue</Button>
    </section>
  )
}

function SessionRetryPrompt({ onReconnect }: { onReconnect: () => void }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">
        Your connection request is still open. Sign in again to review and approve access.
      </p>
      <Button onClick={onReconnect}>Sign in again</Button>
    </section>
  )
}

function ConsentErrorAlerts({
  error,
  onReconnect,
}: {
  error: string | null
  onReconnect: () => void
}) {
  if (!error) return null
  const sessionRetry = error === OAUTH_CONSENT_SESSION_RETRY
  return (
    <>
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
      {sessionRetry ? <SessionRetryPrompt onReconnect={onReconnect} /> : null}
    </>
  )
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
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
  if (!res.ok) {
    return { error: mapConsentDecisionError(res.status) }
  }
  return (await res.json()) as { redirectUrl?: string }
}

async function executeConsentDecisionSubmit(args: {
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
  const token = await args.getAccessToken()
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

// fallow-ignore-next-line complexity
function OAuthConsentAuthenticatedPanel({
  txId,
  connect,
  disconnect,
  getAccessToken,
  onNavigate,
  user,
}: {
  txId: string
  connect: () => void
  disconnect: () => Promise<void>
  getAccessToken: () => Promise<string | null>
  onNavigate: (url: string) => void
  user: ReturnType<typeof useWalletContext>['user']
}) {
  const [context, setContext] = useState<OAuthConsentContext | null>(null)
  const [loadingContext, setLoadingContext] = useState(false)
  const [grants, setGrants] = useState<ConnectedAppGrant[]>([])
  const [grantsError, setGrantsError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [pending, setPending] = useState<Decision | null>(null)
  const [decisionInFlight, setDecisionInFlight] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(false)
  const sessionEpoch = useRef(0)
  const isMounted = useRef(true)
  const accountKeyRef = useRef(user?.id)
  accountKeyRef.current = user?.id
  const txIdRef = useRef(txId)
  txIdRef.current = txId
  const identity = user?.email?.address ?? user?.wallet?.address ?? user?.id
  const accountKey = user?.id

  useEffect(() => {
    isMounted.current = true
    return () => {
      isMounted.current = false
      sessionEpoch.current += 1
    }
  }, [])

  useEffect(() => {
    setGrants([])
    setGrantsError(null)
    setContext(null)
    setPending(null)
    setDecisionInFlight(false)
    submitting.current = false
    sessionEpoch.current += 1

    let cancelled = false
    async function sync() {
      setLoadingContext(true)
      setError(null)
      const state = await fetchInitialOAuthState(txId, getAccessToken)
      if (cancelled) return
      setContext(state.context)
      setGrants(state.grants)
      setGrantsError(state.grantsError)
      setError(state.error)
      setLoadingContext(false)
    }
    void sync()
    return () => {
      cancelled = true
    }
  }, [accountKey, getAccessToken, txId])

  async function signOut() {
    if (decisionInFlight) return
    sessionEpoch.current += 1
    await disconnect()
  }

  async function submitDecision(decision: Decision) {
    if (submitting.current || !txId || !context) return
    submitting.current = true
    setDecisionInFlight(true)
    const submitEpoch = sessionEpoch.current
    const submitAccountKey = accountKey
    const submitTxId = txId
    setPending(decision)
    setError(null)
    let decisionAccepted = false
    try {
      const outcome = await executeConsentDecisionSubmit({
        decision,
        txId,
        getAccessToken,
        submitEpoch,
        submitAccountKey,
        submitTxId,
        sessionEpoch,
        accountKeyRef,
        txIdRef,
        isMounted,
        onNavigate,
      })
      if (outcome.userError) {
        setError(outcome.userError)
        return
      }
      decisionAccepted = outcome.accepted
    } catch {
      setError('Network error while submitting your decision. Please try again.')
    } finally {
      submitting.current = false
      setDecisionInFlight(false)
      if (!decisionAccepted) setPending(null)
    }
  }

  async function revokeGrant(grantId: string) {
    setRevokingId(grantId)
    setError(null)
    try {
      const token = await getAccessToken()
      if (!token) {
        setError('Your session has expired. Sign in again before revoking access.')
        return
      }
      const res = await fetch(`/api/oauth-connections?grantId=${encodeURIComponent(grantId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      })
      if (res.ok) setGrants((prev) => prev.filter((g) => g.grantId !== grantId))
      else setError('Unable to revoke application access.')
    } catch {
      setError('Network error while revoking access. Please try again.')
    } finally {
      setRevokingId(null)
    }
  }

  return (
    <>
      {txId ? (
        <ConsentRequestCard
          loading={loadingContext}
          context={context}
          identity={identity}
          pending={pending}
          onDecision={(decision) => void submitDecision(decision)}
        />
      ) : null}
      <ConsentErrorAlerts error={error} onReconnect={connect} />
      <ConnectedAppsCard
        grants={grants}
        grantsError={grantsError}
        revokingId={revokingId}
        signOutDisabled={decisionInFlight}
        onRevoke={(grantId) => void revokeGrant(grantId)}
        onSignOut={() => void signOut()}
      />
    </>
  )
}

export function OAuthConsentPage({
  txId,
  onNavigate = (url: string) => {
    window.location.assign(url)
  },
}: {
  txId: string
  onNavigate?: (url: string) => void
}) {
  const { configured, ready, authenticated, connect, disconnect, user, getAccessToken } =
    useWalletContext()

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-12">
      <div className="flex items-center gap-3">
        <PixelsLogo className="h-7 w-auto" />
        <span className="text-sm font-medium text-muted-foreground">Account Authorization</span>
      </div>

      {!configured ? (
        <p role="alert">Account sign-in is not configured for this environment.</p>
      ) : !ready ? (
        <p role="status">Loading sign-in…</p>
      ) : !authenticated ? (
        <SignInPrompt onConnect={connect} />
      ) : (
        <OAuthConsentAuthenticatedPanel
          txId={txId}
          connect={connect}
          disconnect={disconnect}
          getAccessToken={getAccessToken}
          onNavigate={onNavigate}
          user={user}
        />
      )}
    </main>
  )
}