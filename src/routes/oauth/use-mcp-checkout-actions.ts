import type { CheckoutUiState } from '@/routes/oauth/checkout-payment-panel'
import type {
  CheckoutGetCallsStatus,
  CheckoutPendingStore,
  PendingCheckoutPayment,
} from '@/routes/oauth/checkout-payment'
import { hasCheckoutPaymentPending } from '@/routes/oauth/checkout-payment'
import {
  payOrResumeMcpCheckout,
  resolvePaymentForCheckoutApi,
  submitCheckoutUsdcPayment,
} from '@/routes/oauth/mcp-checkout-flow'
import type { useSmartWalletOps } from '@/hooks/use-smart-wallet-ops'
import type {
  McpCheckoutDeps,
  McpCheckoutPrice,
  McpCheckoutQuoteResult,
} from '@/routes/oauth/use-mcp-checkout-types'
type PaymentWallet = Pick<PendingCheckoutPayment, 'signer' | 'payer'>

export type McpCheckoutActionDeps = {
  deps: McpCheckoutDeps
  pendingStore: CheckoutPendingStore
  setPending: (payment: PendingCheckoutPayment | null) => void
  setResult: (result: McpCheckoutQuoteResult | null) => void
  setError: (error: string | null) => void
  setBusy: (busy: boolean) => void
  inFlight: { current: boolean }
  price: McpCheckoutPrice | null
  wallet: PaymentWallet | undefined
  sendOps: ReturnType<typeof useSmartWalletOps>['sendOps']
  getCallsStatus: CheckoutGetCallsStatus | null
}

/** Verify / resume confirm: call-id resolution needs the wallet client; stored txHash does not. */
export async function mcpCheckoutConfirmPayment(
  deps: McpCheckoutDeps,
  payment: PendingCheckoutPayment,
  pendingStore: CheckoutPendingStore,
  wallet: PaymentWallet | undefined,
  getCallsStatus: CheckoutGetCallsStatus | null,
  setResult: (result: McpCheckoutQuoteResult) => void,
): Promise<void> {
  if (!payment.txHash && !getCallsStatus) {
    throw new Error('Smart wallet not ready')
  }
  const getStatus: CheckoutGetCallsStatus =
    getCallsStatus ??
    (async () => {
      throw new Error('Smart wallet not ready')
    })

  const confirmed = await resolvePaymentForCheckoutApi(payment, getStatus, pendingStore)
  const next = await deps.requestCheckout({ payment: confirmed, wallet })
  if (next.status !== 'funded') {
    throw new Error('The transfer has not been applied. Retry verification.')
  }
  pendingStore.clear()
  setResult(next)
}

function transferCheckoutUsdc(
  deps: McpCheckoutDeps,
  paymentWallet: PaymentWallet,
  reviewedPrice: McpCheckoutPrice,
  sendOps: McpCheckoutActionDeps['sendOps'],
  pendingStore: CheckoutPendingStore,
  confirm: (payment: PendingCheckoutPayment) => Promise<void>,
) {
  return submitCheckoutUsdcPayment({
    storage: () => localStorage,
    storageKey: deps.storageKey,
    paymentWallet,
    buildOp: () => deps.buildTransferOp(reviewedPrice),
    sendOps,
    pending: pendingStore,
  }).then((payment) => confirm(payment))
}

export function bindMcpCheckoutActions(input: McpCheckoutActionDeps) {
  const {
    deps,
    pendingStore,
    setPending,
    setResult,
    setError,
    setBusy,
    inFlight,
    price,
    wallet,
    sendOps,
    getCallsStatus,
  } = input

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await deps.checkoutLock(operation)
    } catch (failure) {
      setError(deps.errorText(failure))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const confirm = (payment: PendingCheckoutPayment) =>
    mcpCheckoutConfirmPayment(deps, payment, pendingStore, wallet, getCallsStatus, setResult)

  return {
    pay: () =>
      void run(() =>
        payOrResumeMcpCheckout({
          pendingStore,
          setPending,
          price,
          wallet,
          resolvePayablePrice: (displayed) =>
            deps.resolvePayablePrice(displayed, wallet, (latest) => setResult(latest)),
          setResult: (next) => setResult(next),
          transfer: (paymentWallet, reviewedPrice) =>
            transferCheckoutUsdc(
              deps,
              paymentWallet,
              reviewedPrice,
              sendOps,
              pendingStore,
              confirm,
            ),
          confirmPayment: confirm,
        }),
      ),
    verify: (payment: PendingCheckoutPayment) => void run(() => confirm(payment)),
    showPrice: () => void run(async () => setResult(await deps.requestCheckout({ wallet }))),
  }
}

export function mcpCheckoutPendingForUi(
  pendingStore: CheckoutPendingStore,
): CheckoutUiState['pending'] {
  const displayed = pendingStore.read()
  return hasCheckoutPaymentPending(displayed) ? displayed : null
}
