import { useEffect, useRef, useState } from 'react'
import {
  type ConnectedAppGrant,
  type Decision,
  type OAuthConsentContext,
  fetchInitialOAuthState,
  revokeOAuthConnectionGrant,
} from './oauth-consent-api'
import { useConsentDecision } from './use-consent-decision'

export function useOAuthConsentSession(args: {
  txId: string
  accountKey: string | undefined
  userId: string | undefined
  getAccessToken: () => Promise<string | null>
  disconnect: () => Promise<void>
  onNavigate: (url: string) => void
}) {
  const [context, setContext] = useState<OAuthConsentContext | null>(null)
  const [loadingContext, setLoadingContext] = useState(false)
  const [grants, setGrants] = useState<ConnectedAppGrant[]>([])
  const [grantsError, setGrantsError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [pending, setPending] = useState<Decision | null>(null)
  const [decisionInFlight, setDecisionInFlight] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const sessionEpoch = useRef(0)
  const isMounted = useRef(true)
  const accountKeyRef = useRef(args.userId)
  accountKeyRef.current = args.userId
  const txIdRef = useRef(args.txId)
  txIdRef.current = args.txId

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
    sessionEpoch.current += 1

    let cancelled = false
    async function sync() {
      setLoadingContext(true)
      setError(null)
      const state = await fetchInitialOAuthState(args.txId, args.getAccessToken)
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
  }, [args.accountKey, args.getAccessToken, args.txId])

  const { submitDecision } = useConsentDecision({
    txId: args.txId,
    context,
    accountKey: args.accountKey,
    getAccessToken: args.getAccessToken,
    sessionEpoch,
    accountKeyRef,
    txIdRef,
    isMounted,
    onNavigate: args.onNavigate,
    setError,
    setPending,
    setDecisionInFlight,
  })

  async function signOut() {
    if (decisionInFlight) return
    sessionEpoch.current += 1
    await args.disconnect()
  }

  async function revokeGrant(grantId: string) {
    setRevokingId(grantId)
    setError(null)
    try {
      const outcome = await revokeOAuthConnectionGrant(grantId, args.getAccessToken)
      if (outcome.ok) {
        setGrants((prev) => prev.filter((g) => g.grantId !== grantId))
      } else {
        setError(outcome.userError)
      }
    } catch {
      setError('Your session has expired. Sign in again before revoking access.')
    } finally {
      setRevokingId(null)
    }
  }

  return {
    context,
    loadingContext,
    grants,
    grantsError,
    revokingId,
    pending,
    decisionInFlight,
    error,
    submitDecision,
    signOut,
    revokeGrant,
  }
}