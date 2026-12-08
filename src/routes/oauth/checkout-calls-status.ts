import type { GetCallsStatusReturnType } from 'viem/actions'
import { primaryTxHashFromCallsStatus } from '@/hooks/calls-status-tx-hash'

/**
 * EIP-5792 `wallet_getCallsStatus` numeric `status` field (https://eips.ethereum.org/EIPS/eip-5792):
 * 100 pending · 200 confirmed · 400 offchain failure · 500 complete on-chain revert · 600 partial revert.
 *
 * viem maps codes 300–699 to `status: 'failure'` while preserving numeric `statusCode`
 * (https://viem.sh/docs/actions/wallet/getCallsStatus).
 */
export function readEip5792CallsStatusCode(status: GetCallsStatusReturnType): number | undefined {
  const code = status.statusCode
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined
}

export class CheckoutPaymentTerminalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CheckoutPaymentTerminalError'
  }
}

/** Shared outcome for initial wait and verify — keyed on numeric statusCode, not viem's `failure` bucket. */
export type Eip5792CheckoutStatusOutcome =
  | 'pending'
  | 'success'
  | 'complete_failure'
  | 'keep_verify'

const VERIFY_AGAIN =
  'The transfer is not verified yet. Retry verification without paying again.'

export function classifyEip5792CheckoutStatus(
  status: GetCallsStatusReturnType,
): Eip5792CheckoutStatusOutcome {
  const statusCode = readEip5792CallsStatusCode(status)
  if (statusCode === 500) return 'complete_failure'
  if (statusCode !== undefined && statusCode >= 200 && statusCode < 300) return 'success'
  if (statusCode !== undefined && statusCode >= 100 && statusCode < 200) return 'pending'
  if (statusCode === undefined) {
    if (status.status === 'success') return 'success'
    if (status.status === 'pending' || status.status === undefined) return 'pending'
    return 'keep_verify'
  }
  return 'keep_verify'
}

/** Throws when the batch is not ready to redeem (400/600/unknown keep Verify; only 500 clears pending). */
function assertEip5792CheckoutStatusSuccess(status: GetCallsStatusReturnType): void {
  const outcome = classifyEip5792CheckoutStatus(status)
  const code = readEip5792CallsStatusCode(status)
  switch (outcome) {
    case 'success':
      return
    case 'complete_failure':
      throw new CheckoutPaymentTerminalError(
        `Transaction failed (status ${String(code ?? status.statusCode)})`,
      )
    case 'pending':
    case 'keep_verify':
      throw new Error(VERIFY_AGAIN)
    default: {
      const neverOutcome: never = outcome
      throw new Error(`Unexpected calls status outcome: ${String(neverOutcome)}`)
    }
  }
}

export function checkoutStatusWaitError(status: GetCallsStatusReturnType): Error | null {
  try {
    assertEip5792CheckoutStatusSuccess(status)
    return null
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

export function isCompleteBatchFailureStatusCode(statusCode: number | undefined): boolean {
  return statusCode === 500
}

export function confirmedTxHashFromCallsStatus(
  status: GetCallsStatusReturnType,
): string | undefined {
  assertEip5792CheckoutStatusSuccess(status)
  return primaryTxHashFromCallsStatus(status)
}