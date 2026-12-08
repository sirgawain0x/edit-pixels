import { useCallback } from 'react'
import type { Address, Hex } from 'viem'
import { useWalletContext } from '@/context/wallet-context'
import { buildGasPaymasterCapabilities } from '@/config/gas-sponsorship'
import { createLogger } from '@/shared/logging/logger'
import { primaryTxHashFromCallsStatus, txHashesFromCallsStatus } from '@/hooks/calls-status-tx-hash'

const log = createLogger('smart-wallet-ops')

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

export interface SendOpsOptions {
  /** Runs after the batch is submitted, before waiting for confirmation. */
  onSubmitted?: (info: { callId: string }) => void
}

export function useSmartWalletOps() {
  const { smartWalletClient, chain, account } = useWalletContext()

  const sendOps = useCallback(
    async (ops: SmartWalletOp[], options?: SendOpsOptions): Promise<SendOpsResult> => {
      if (!smartWalletClient) throw new Error('Smart wallet not ready')
      if (!account) throw new Error('Smart account not provisioned yet')

      const capabilities = chain ? buildGasPaymasterCapabilities(chain.id) : null

      let prepared = await smartWalletClient.prepareCalls({
        account,
        calls: ops.map((op) => ({
          to: op.target,
          data: op.data,
          value: op.value,
        })),
        ...(capabilities ? { capabilities } : {}),
      })

      // ERC-20 gas policies in pre-op mode return a permit signature request
      // that must be signed and folded back into a second prepareCalls.
      if (prepared.type === 'paymaster-permit') {
        log.warn('Paymaster requested ERC-20 permit; signing and re-preparing')
        const signature = await smartWalletClient.signSignatureRequest(prepared.signatureRequest)
        prepared = await smartWalletClient.prepareCalls({
          account,
          calls: prepared.modifiedRequest.calls,
          capabilities: prepared.modifiedRequest.capabilities,
          paymasterPermitSignature: signature,
        })
      }

      const signed = await smartWalletClient.signPreparedCalls(prepared)
      const { id: callId } = await smartWalletClient.sendPreparedCalls(signed)
      try {
        options?.onSubmitted?.({ callId })
      } catch (callbackError) {
        log.warn('sendOps onSubmitted callback failed; continuing confirmation wait', {
          error: String(callbackError),
        })
      }

      const status = await smartWalletClient.waitForCallsStatus({ id: callId })
      if (status.status !== 'success') {
        throw new Error(`Transaction failed (status ${String(status.statusCode)})`)
      }
      const txHash = primaryTxHashFromCallsStatus(status)
      if (!txHash) throw new Error('Transaction confirmed without a receipt')
      return { callId, txHash, txHashes: txHashesFromCallsStatus(status) }
    },
    [smartWalletClient, chain, account],
  )

  return { sendOps, ready: Boolean(smartWalletClient && account) }
}
