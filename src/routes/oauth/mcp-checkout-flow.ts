import type { GetCallsStatusReturnType } from 'viem/actions'
import {
  payCheckoutUsdcTransfer,
  preflightCheckoutPaymentStorage,
  resolveCheckoutPaymentTxHash,
  shouldClearCheckoutPendingOnError,
  type CheckoutSendOps,
  type CheckoutPendingStore,
  type ConfirmedCheckoutPayment,
  type PendingCheckoutPayment,
} from '@/routes/oauth/checkout-payment'
import type { SmartWalletOp } from '@/hooks/use-smart-wallet-ops'
import { hasCheckoutPaymentPending } from '@/routes/oauth/checkout-payment'
import type {
  McpCheckoutPrice,
  McpCheckoutQuoteResult,
} from '@/routes/oauth/use-mcp-checkout-types'

type GetCallsStatus = (callId: string) => Promise<GetCallsStatusReturnType>

type PaymentWallet = Pick<PendingCheckoutPayment, 'signer' | 'payer'>

type PayOrResumeMcpCheckoutInput = {
  pendingStore: CheckoutPendingStore
  setPending: (payment: PendingCheckoutPayment) => void
  price: McpCheckoutPrice | null
  wallet: PaymentWallet | undefined
  resolvePayablePrice: (displayed: McpCheckoutPrice) => Promise<McpCheckoutQuoteResult>
  setResult: (result: McpCheckoutQuoteResult) => void
  transfer: (wallet: PaymentWallet, price: McpCheckoutPrice) => Promise<void>
  confirmPayment: (payment: PendingCheckoutPayment) => Promise<void>
}

async function resumeMcpCheckoutPayment(
  input: Pick<PayOrResumeMcpCheckoutInput, 'setPending' | 'confirmPayment'>,
  previous: PendingCheckoutPayment,
) {
  input.setPending(previous)
  await input.confirmPayment(previous)
}

async function startMcpCheckoutPayment(
  input: Pick<
    PayOrResumeMcpCheckoutInput,
    'price' | 'wallet' | 'resolvePayablePrice' | 'setResult' | 'transfer'
  >,
) {
  if (!input.price || !input.wallet) return
  const next = await input.resolvePayablePrice(input.price)
  input.setResult(next)
  if (next.status !== 'payment_required') return
  await input.transfer(input.wallet, next)
}

export async function payOrResumeMcpCheckout(input: PayOrResumeMcpCheckoutInput): Promise<void> {
  const previous = input.pendingStore.read()
  if (hasCheckoutPaymentPending(previous)) {
    await resumeMcpCheckoutPayment(input, previous)
    return
  }
  await startMcpCheckoutPayment(input)
}

export async function resolvePaymentForCheckoutApi(
  payment: PendingCheckoutPayment,
  getCallsStatus: GetCallsStatus,
  pending: CheckoutPendingStore,
): Promise<ConfirmedCheckoutPayment> {
  if (payment.txHash) return payment as ConfirmedCheckoutPayment
  try {
    const resolved = await resolveCheckoutPaymentTxHash(payment, getCallsStatus)
    pending.remember(resolved)
    return resolved
  } catch (error) {
    if (shouldClearCheckoutPendingOnError(error)) pending.clear()
    throw error
  }
}

export async function submitCheckoutUsdcPayment(input: {
  storage: () => Storage
  storageKey: string
  paymentWallet: Pick<PendingCheckoutPayment, 'signer' | 'payer'>
  buildOp: () => SmartWalletOp
  sendOps: CheckoutSendOps
  pending: CheckoutPendingStore
}): Promise<ConfirmedCheckoutPayment> {
  const existing = preflightCheckoutPaymentStorage(input.storage, input.storageKey)
  if (existing) {
    input.pending.remember(existing)
    throw new Error('A payment is already pending. Retry verification without paying again.')
  }
  const remember = (payment: PendingCheckoutPayment) => input.pending.remember(payment)
  try {
    const payment = await payCheckoutUsdcTransfer({
      paymentWallet: input.paymentWallet,
      buildOp: input.buildOp,
      sendOps: input.sendOps,
      onSubmitted: remember,
    })
    remember(payment)
    return payment
  } catch (error) {
    if (shouldClearCheckoutPendingOnError(error)) input.pending.clear()
    throw error
  }
}
