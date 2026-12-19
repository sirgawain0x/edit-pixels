import type { GetCallsStatusReturnType } from 'viem/actions'
import type { Hex } from 'viem'

/** Unique mined tx hashes from a wallet_getCallsStatus payload. */
export function txHashesFromCallsStatus(status: GetCallsStatusReturnType): Hex[] {
  return [
    ...new Set(
      (status.receipts ?? []).map((r) => r.transactionHash).filter((h): h is Hex => Boolean(h)),
    ),
  ]
}

/** Last receipt hash when multiple are present (batched calls). */
export function primaryTxHashFromCallsStatus(status: GetCallsStatusReturnType): Hex | undefined {
  const hashes = txHashesFromCallsStatus(status)
  return hashes[hashes.length - 1]
}