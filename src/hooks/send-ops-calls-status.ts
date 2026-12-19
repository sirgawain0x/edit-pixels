import type { GetCallsStatusReturnType } from 'viem/actions'
import type { Hex } from 'viem'
import { primaryTxHashFromCallsStatus } from '@/hooks/calls-status-tx-hash'

/** Numeric EIP-5792 `wallet_getCallsStatus` status (see eips.ethereum.org/EIPS/eip-5792). */
export function readEip5792CallsStatusCode(status: GetCallsStatusReturnType): number | undefined {
  const code = status.statusCode
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined
}

function isSuccessfulEip5792CallsStatus(status: GetCallsStatusReturnType): boolean {
  const statusCode = readEip5792CallsStatusCode(status)
  if (statusCode !== undefined) return statusCode >= 200 && statusCode < 300
  return status.status === 'success'
}

/** Generic smart-wallet send confirmation: any non-success is a failed transaction. */
function sendOpsCallsStatusError(status: GetCallsStatusReturnType): Error | null {
  if (isSuccessfulEip5792CallsStatus(status)) return null
  const statusCode = readEip5792CallsStatusCode(status)
  const label =
    statusCode !== undefined ? String(statusCode) : String(status.status ?? 'unknown')
  return new Error(`Transaction failed (status ${label})`)
}

export function confirmedTxHashFromSendOpsCallsStatus(
  status: GetCallsStatusReturnType,
): Hex | undefined {
  const failure = sendOpsCallsStatusError(status)
  if (failure) throw failure
  return primaryTxHashFromCallsStatus(status)
}