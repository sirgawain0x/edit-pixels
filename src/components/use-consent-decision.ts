import { useRef } from 'react'
import {
  type Decision,
  type OAuthConsentContext,
  executeConsentDecisionSubmit,
} from './oauth-consent-api'

export function useConsentDecision(args: {
  txId: string
  context: OAuthConsentContext | null
  accountKey: string | undefined
  getAccessToken: () => Promise<string | null>
  sessionEpoch: { current: number }
  accountKeyRef: { current: string | undefined }
  txIdRef: { current: string }
  isMounted: { current: boolean }
  onNavigate: (url: string) => void
  setError: (error: string | null) => void
  setPending: (pending: Decision | null) => void
  setDecisionInFlight: (inFlight: boolean) => void
}) {
  const submitting = useRef(false)

  async function submitDecision(decision: Decision) {
    if (submitting.current || !args.txId || !args.context) return
    submitting.current = true
    args.setDecisionInFlight(true)
    const submitEpoch = args.sessionEpoch.current
    const submitAccountKey = args.accountKey
    const submitTxId = args.txId
    args.setPending(decision)
    args.setError(null)
    let decisionAccepted = false
    try {
      const outcome = await executeConsentDecisionSubmit({
        decision,
        txId: args.txId,
        getAccessToken: args.getAccessToken,
        submitEpoch,
        submitAccountKey,
        submitTxId,
        sessionEpoch: args.sessionEpoch,
        accountKeyRef: args.accountKeyRef,
        txIdRef: args.txIdRef,
        isMounted: args.isMounted,
        onNavigate: args.onNavigate,
      })
      if (outcome.userError) {
        args.setError(outcome.userError)
        return
      }
      decisionAccepted = outcome.accepted
    } catch {
      args.setError('Network error while submitting your decision. Please try again.')
    } finally {
      submitting.current = false
      args.setDecisionInFlight(false)
      if (!decisionAccepted) args.setPending(null)
    }
  }

  return { submitDecision }
}