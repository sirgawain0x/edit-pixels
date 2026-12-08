import { useCallback } from 'react'
import type { Address, Hex } from 'viem'
import { useWalletContext } from '@/context/wallet-context'
import { executeSendSmartWalletOps } from '@/hooks/smart-wallet-send-ops'

export interface SmartWalletOp {
  target: Address
  data: Hex
  value: bigint
}

export interface SendOpsResult {
  /** wallet_sendPreparedCalls batch id; usable with wallet_getCallsStatus before mined. */
  callId: string
  /** Mined transaction hash containing the user operation. */
  txHash: Hex
  /** All unique receipt tx hashes (batched calls may expose more than one). */
  txHashes: Hex[]
}

export type SendOpsCallsStatusConfirmation = 'default' | 'checkout'

export interface SendOpsOptions {
  /** Runs after the batch is submitted, before waiting for confirmation. */
  onSubmitted?: (info: { callId: string }) => void
  /**
   * How to interpret EIP-5792 status after confirmation. Checkout keeps Verify for 400/600;
   * all other sends use generic transaction failure messages.
   */
  callsStatusConfirmation?: SendOpsCallsStatusConfirmation
}

export function useSmartWalletOps() {
  const { smartWalletClient, chain, account } = useWalletContext()

  const sendOps = useCallback(
    async (ops: SmartWalletOp[], options?: SendOpsOptions): Promise<SendOpsResult> => {
      if (!smartWalletClient) throw new Error('Smart wallet not ready')
      if (!account) throw new Error('Smart account not provisioned yet')
      return executeSendSmartWalletOps(smartWalletClient, account, chain, ops, options)
    },
    [smartWalletClient, chain, account],
  )

  return { sendOps, ready: Boolean(smartWalletClient && account) }
}
