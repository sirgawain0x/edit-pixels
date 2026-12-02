import { PixelsLogo } from '@/components/brand/pixels-logo'
import { Button } from '@/components/ui/button'
import { useWalletContext } from '@/context/wallet-context'
import type { Decision } from './oauth-consent-api'
import type { ConnectedAppGrant, OAuthConsentContext } from './oauth-consent-api'
import { isOAuthConsentSessionRetryError } from './oauth-consent-errors'
import { useOAuthConsentSession } from './use-oauth-consent-session'

export { OAUTH_CONSENT_DEAD_TX, OAUTH_CONSENT_SESSION_RETRY } from './oauth-consent-errors'

const SCOPE_DESCRIPTIONS: Record<string, string> = {
  'pixels:read': 'View capabilities, compute estimates, and status of your render jobs',
  'pixels:generate': 'Generate preview clips and HD video clips on your behalf',
  'pixels:direct': 'Run Creative Director multi-scene productions on your behalf',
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

function OAuthConsentSessionRetryCard({
  onReauthenticate,
}: {
  onReauthenticate: () => Promise<void>
}) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">
        Your connection request is still open. Sign in again to review and approve access.
      </p>
      <Button onClick={() => void onReauthenticate()}>Sign in again</Button>
    </section>
  )
}

function ConsentErrorAlerts({
  error,
  onReauthenticate,
}: {
  error: string | null
  onReauthenticate: () => Promise<void>
}) {
  if (!error) return null
  return (
    <>
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
      {isOAuthConsentSessionRetryError(error) ? (
        <OAuthConsentSessionRetryCard onReauthenticate={onReauthenticate} />
      ) : null}
    </>
  )
}

function OAuthConsentTxSection({
  txId,
  loading,
  context,
  identity,
  pending,
  onDecision,
}: {
  txId: string
  loading: boolean
  context: OAuthConsentContext | null
  identity?: string
  pending: Decision | null
  onDecision: (decision: Decision) => void
}) {
  if (!txId) return null
  return (
    <ConsentRequestCard
      loading={loading}
      context={context}
      identity={identity}
      pending={pending}
      onDecision={onDecision}
    />
  )
}

function OAuthConsentAuthenticatedPanel({
  txId,
  reauthenticate,
  disconnect,
  getAccessToken,
  onNavigate,
  user,
}: {
  txId: string
  reauthenticate: () => Promise<void>
  disconnect: () => Promise<void>
  getAccessToken: () => Promise<string | null>
  onNavigate: (url: string) => void
  user: ReturnType<typeof useWalletContext>['user']
}) {
  const accountKey = user?.id
  const identity = user?.email?.address ?? user?.wallet?.address ?? user?.id

  const session = useOAuthConsentSession({
    txId,
    accountKey,
    userId: user?.id,
    getAccessToken,
    disconnect,
    onNavigate,
  })

  return (
    <>
      <OAuthConsentTxSection
        txId={txId}
        loading={session.loadingContext}
        context={session.context}
        identity={identity}
        pending={session.pending}
        onDecision={(decision) => void session.submitDecision(decision)}
      />
      <ConsentErrorAlerts error={session.error} onReauthenticate={reauthenticate} />
      <ConnectedAppsCard
        grants={session.grants}
        grantsError={session.grantsError}
        revokingId={session.revokingId}
        signOutDisabled={session.decisionInFlight}
        onRevoke={(grantId) => void session.revokeGrant(grantId)}
        onSignOut={() => void session.signOut()}
      />
    </>
  )
}

function OAuthConsentMainBody({
  configured,
  ready,
  authenticated,
  connect,
  txId,
  reauthenticate,
  disconnect,
  getAccessToken,
  onNavigate,
  user,
}: {
  configured: boolean
  ready: boolean
  authenticated: boolean
  connect: () => void
  txId: string
  reauthenticate: () => Promise<void>
  disconnect: () => Promise<void>
  getAccessToken: () => Promise<string | null>
  onNavigate: (url: string) => void
  user: ReturnType<typeof useWalletContext>['user']
}) {
  if (!configured) {
    return <p role="alert">Account sign-in is not configured for this environment.</p>
  }
  if (!ready) {
    return <p role="status">Loading sign-in…</p>
  }
  if (!authenticated) {
    return <SignInPrompt onConnect={connect} />
  }
  return (
    <OAuthConsentAuthenticatedPanel
      txId={txId}
      reauthenticate={reauthenticate}
      disconnect={disconnect}
      getAccessToken={getAccessToken}
      onNavigate={onNavigate}
      user={user}
    />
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
  const { configured, ready, authenticated, connect, disconnect, reauthenticate, user, getAccessToken } =
    useWalletContext()

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-12">
      <div className="flex items-center gap-3">
        <PixelsLogo className="h-7 w-auto" />
        <span className="text-sm font-medium text-muted-foreground">Account Authorization</span>
      </div>
      <OAuthConsentMainBody
        configured={configured}
        ready={ready}
        authenticated={authenticated}
        connect={connect}
        txId={txId}
        reauthenticate={reauthenticate}
        disconnect={disconnect}
        getAccessToken={getAccessToken}
        onNavigate={onNavigate}
        user={user}
      />
    </main>
  )
}