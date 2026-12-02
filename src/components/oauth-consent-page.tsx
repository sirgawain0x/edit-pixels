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

async function fetchConsentContext(
  txId: string,
  token: string,
): Promise<{ context: OAuthConsentContext | null; error: string | null }> {
  const res = await fetch(`/api/oauth-consent-context?tx=${encodeURIComponent(txId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
  if (res.ok) {
    return { context: (await res.json()) as OAuthConsentContext, error: null }
  }
  const error =
    res.status === 404
      ? 'This authorization request has expired or was already used. Restart connecting from your AI app.'
      : 'Unable to load authorization request details.'
  return { context: null, error }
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

async function loadConsentForTx(
  txId: string,
  token: string,
): Promise<{ context: OAuthConsentContext | null; error: string | null }> {
  if (!txId) return { context: null, error: null }
  return fetchConsentContext(txId, token)
}

async function runAuthenticatedConsentLoad(options: {
  txId: string
  getAccessToken: () => Promise<string | null>
  isCancelled: () => boolean
  onSessionExpired: () => void
  onConsentLoaded: (result: { context: OAuthConsentContext | null; error: string | null }) => void
  onGrantsLoaded: (result: { grants: ConnectedAppGrant[]; error: string | null }) => void
  onLoadFailed: () => void
}): Promise<void> {
  try {
    const token = await options.getAccessToken()
    if (options.isCancelled()) return
    if (!token) {
      options.onSessionExpired()
      return
    }

    const consent = await loadConsentForTx(options.txId, token)
    if (options.isCancelled()) return
    options.onConsentLoaded(consent)

    const grants = await fetchConnectedGrants(token)
    if (options.isCancelled()) return
    options.onGrantsLoaded(grants)
  } catch {
    if (!options.isCancelled()) options.onLoadFailed()
  }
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

      <div className="space-y-2 rounded-lg bg-muted/40 p-4">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Requested permissions
        </p>
        <ul className="space-y-2 text-sm">
          {context.scopes.map((scope) => (
            <li key={scope} className="flex flex-col">
              <span className="font-mono text-xs text-foreground">{scope}</span>
              <span className="text-muted-foreground">{SCOPE_DESCRIPTIONS[scope] ?? scope}</span>
            </li>
          ))}
        </ul>
      </div>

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
  onRevoke,
  onSignOut,
}: {
  grants: ConnectedAppGrant[]
  grantsError: string | null
  revokingId: string | null
  onRevoke: (grantId: string) => void
  onSignOut: () => void
}) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Connected AI Applications</h2>
        <Button variant="ghost" size="sm" onClick={onSignOut}>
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
  const [context, setContext] = useState<OAuthConsentContext | null>(null)
  const [loadingContext, setLoadingContext] = useState(false)
  const [grants, setGrants] = useState<ConnectedAppGrant[]>([])
  const [grantsError, setGrantsError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [pending, setPending] = useState<Decision | null>(null)
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(false)
  const identity = user?.email?.address ?? user?.wallet?.address ?? user?.id
  const accountKey = user?.id

  useEffect(() => {
    setGrants([])
    setGrantsError(null)
    setContext(null)

    if (!ready || !authenticated) return
    let cancelled = false

    async function load() {
      setLoadingContext(true)
      setError(null)
      await runAuthenticatedConsentLoad({
        txId,
        getAccessToken,
        isCancelled: () => cancelled,
        onSessionExpired: () => setError(SESSION_EXPIRED_ERROR),
        onConsentLoaded: ({ context: nextContext, error: consentError }) => {
          setContext(nextContext)
          if (consentError) setError(consentError)
        },
        onGrantsLoaded: ({ grants: nextGrants, error: listError }) => {
          setGrants(nextGrants)
          setGrantsError(listError)
        },
        onLoadFailed: () => {
          setError('Unable to reach Creative Pixels authorization service. Please try again.')
        },
      })
      if (!cancelled) setLoadingContext(false)
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [ready, authenticated, accountKey, getAccessToken, txId])

  async function submitDecision(decision: Decision) {
    if (submitting.current || !txId || !context) return
    submitting.current = true
    setPending(decision)
    setError(null)
    try {
      const token = await getAccessToken()
      if (!token) {
        setError('Your session has expired. Sign in again before retrying.')
        return
      }
      const res = await fetch('/api/oauth-consent-decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ txId, decision }),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      })
      if (!res.ok) {
        setError('Unable to complete authorization. Restart the connection flow from your AI app.')
        return
      }
      const data = (await res.json()) as { redirectUrl?: string }
      if (data.redirectUrl) onNavigate(data.redirectUrl)
    } catch {
      setError('Network error while submitting your decision. Please try again.')
    } finally {
      submitting.current = false
      setPending(null)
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
      if (res.ok) {
        setGrants((prev) => prev.filter((g) => g.grantId !== grantId))
      } else {
        setError('Unable to revoke application access.')
      }
    } catch {
      setError('Network error while revoking access. Please try again.')
    } finally {
      setRevokingId(null)
    }
  }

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
        <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6">
          <h1 className="text-xl font-semibold">Sign in to Creative Pixels</h1>
          <p className="text-sm text-muted-foreground">
            Sign in with your existing Pixels account to review and approve AI application access.
          </p>
          <Button onClick={connect}>Sign in to continue</Button>
        </section>
      ) : (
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
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <ConnectedAppsCard
            grants={grants}
            grantsError={grantsError}
            revokingId={revokingId}
            onRevoke={(grantId) => void revokeGrant(grantId)}
            onSignOut={() => void disconnect()}
          />
        </>
      )}
    </main>
  )
}