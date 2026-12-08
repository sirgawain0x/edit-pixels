import type { GetCallsStatusReturnType } from 'viem/actions'
import { primaryTxHashFromCallsStatus } from '@/hooks/calls-status-tx-hash'
import type { SendOpsOptions, SendOpsResult, SmartWalletOp } from '@/hooks/use-smart-wallet-ops'

export interface PendingCheckoutPayment {
  signer: string
  payer: string
  txHash?: string
  callId?: string
}

export type ConfirmedCheckoutPayment = PendingCheckoutPayment & { txHash: string }

export type CheckoutSendOps = (
  ops: SmartWalletOp[],
  options?: SendOpsOptions,
) => Promise<SendOpsResult>

export type CheckoutGetCallsStatus = (callId: string) => Promise<GetCallsStatusReturnType>

export function readStoredCheckoutPayment(raw: string | null): PendingCheckoutPayment | null {
  if (raw === null || raw === 'null') return null
  try {
    const parsed = JSON.parse(raw) as PendingCheckoutPayment | null
    if (!parsed?.signer || !parsed?.payer) return null
    if (!parsed.txHash && !parsed.callId) return null
    return parsed
  } catch {
    return null
  }
}

export function hasCheckoutPaymentPending(
  payment: PendingCheckoutPayment | null,
): payment is PendingCheckoutPayment {
  return payment !== null
}

export async function resolveCheckoutPaymentTxHash(
  payment: PendingCheckoutPayment,
  getCallsStatus: CheckoutGetCallsStatus,
): Promise<ConfirmedCheckoutPayment> {
  if (payment.txHash) return payment as ConfirmedCheckoutPayment
  if (!payment.callId) {
    throw new Error('This payment record is incomplete. Contact support if funds left your wallet.')
  }

  const status = await getCallsStatus(payment.callId)
  if (status.status === 'pending' || status.status === undefined) {
    throw new Error(
      'The transfer is not verified yet. Retry verification without paying again.',
    )
  }
  if (status.status !== 'success') {
    throw new Error(`Transaction failed (status ${String(status.statusCode)})`)
  }

  const txHash = primaryTxHashFromCallsStatus(status)
  if (!txHash) {
    throw new Error(
      'The transfer is not verified yet. Retry verification without paying again.',
    )
  }

  return { ...payment, txHash }
}

/**
 * Submits the USDC transfer and confirms it mined. `onSubmitted` runs with the call id before the
 * confirmation wait so a timeout after submit is recoverable via verify.
 */
export async function payCheckoutUsdcTransfer(input: {
  paymentWallet: Pick<PendingCheckoutPayment, 'signer' | 'payer'>
  buildOp: () => SmartWalletOp
  sendOps: CheckoutSendOps
  onSubmitted: (payment: PendingCheckoutPayment) => void
}): Promise<ConfirmedCheckoutPayment> {
  const { callId, txHash } = await input.sendOps([input.buildOp()], {
    onSubmitted: ({ callId: submittedId }) => {
      input.onSubmitted({ ...input.paymentWallet, callId: submittedId })
    },
  })

  return { ...input.paymentWallet, callId, txHash }
}