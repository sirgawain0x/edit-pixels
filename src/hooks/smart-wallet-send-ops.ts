import type { Address, Chain, Hex } from 'viem'
import { buildGasPaymasterCapabilities } from '@/config/gas-sponsorship'
import { createLogger } from '@/shared/logging/logger'
import { txHashesFromCallsStatus } from '@/hooks/calls-status-tx-hash'
import { confirmedTxHashFromSendOpsCallsStatus } from '@/hooks/send-ops-calls-status'
import { confirmedTxHashFromCallsStatus } from '@/routes/oauth/checkout-calls-status'
import type { SendOpsOptions, SendOpsResult, SmartWalletOp } from '@/hooks/use-smart-wallet-ops'
import type { WalletContextValue } from '@/context/wallet-context'

const log = createLogger('smart-wallet-ops')

type WalletClient = NonNullable<WalletContextValue['smartWalletClient']>

async function prepareWalletCalls(
  client: WalletClient,
  account: Address,
  chain: Chain | null,
  ops: SmartWalletOp[],
) {
  const capabilities = chain ? buildGasPaymasterCapabilities(chain.id) : null
  let prepared = await client.prepareCalls({
    account,
    calls: ops.map((op) => ({ to: op.target, data: op.data, value: op.value })),
    ...(capabilities ? { capabilities } : {}),
  })

  if (prepared.type !== 'paymaster-permit') return prepared

  log.warn('Paymaster requested ERC-20 permit; signing and re-preparing')
  const signature = await client.signSignatureRequest(prepared.signatureRequest)
  return client.prepareCalls({
    account,
    calls: prepared.modifiedRequest.calls,
    capabilities: prepared.modifiedRequest.capabilities,
    paymasterPermitSignature: signature,
  })
}

function notifySubmitted(options: SendOpsOptions | undefined, callId: string) {
  try {
    options?.onSubmitted?.({ callId })
  } catch (callbackError) {
    log.warn('sendOps onSubmitted callback failed; continuing confirmation wait', {
      error: String(callbackError),
    })
  }
}

export async function executeSendSmartWalletOps(
  client: WalletClient,
  account: Address,
  chain: Chain | null,
  ops: SmartWalletOp[],
  options?: SendOpsOptions,
): Promise<SendOpsResult> {
  const prepared = await prepareWalletCalls(client, account, chain, ops)
  const signed = await client.signPreparedCalls(prepared)
  const { id: callId } = await client.sendPreparedCalls(signed)
  notifySubmitted(options, callId)

  const status = await client.waitForCallsStatus({ id: callId })
  const confirmStatus =
    options?.callsStatusConfirmation === 'checkout'
      ? confirmedTxHashFromCallsStatus
      : confirmedTxHashFromSendOpsCallsStatus
  const txHash = confirmStatus(status) as Hex | undefined
  if (!txHash) throw new Error('Transaction confirmed without a receipt')
  return { callId, txHash, txHashes: txHashesFromCallsStatus(status) }
}