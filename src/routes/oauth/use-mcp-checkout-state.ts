import { useRef, useState } from 'react'
import { base } from 'viem/chains'
import { useWalletContext } from '@/context/wallet-context'
import { useSmartWalletOps } from '@/hooks/use-smart-wallet-ops'
import { useUsdcBalance } from '@/hooks/use-usdc-balance'
import {
  createCheckoutPendingStore,
  type CheckoutPendingStore,
  type PendingCheckoutPayment,
} from '@/routes/oauth/checkout-payment'
import type {
  McpCheckoutDeps,
  McpCheckoutPrice,
  McpCheckoutQuoteResult,
} from '@/routes/oauth/use-mcp-checkout-types'
import type { CheckoutGetCallsStatus } from '@/routes/oauth/checkout-payment'
type PaymentWallet = Pick<PendingCheckoutPayment, 'signer' | 'payer'>

function paymentRequiredPrice(result: McpCheckoutQuoteResult | null): McpCheckoutPrice | null {
  if (result?.status !== 'payment_required') return null
  return result
}

function checkoutPaymentWallet(
  payer: string | undefined,
  signer: string | undefined,
): PaymentWallet | undefined {
  if (!payer || !signer) return undefined
  return { payer, signer }
}

function checkoutGetCallsStatus(
  client: ReturnType<typeof useWalletContext>['smartWalletClient'],
): CheckoutGetCallsStatus | null {
  if (!client) return null
  return (callId) => client.getCallsStatus({ id: callId })
}

function reactPendingStore(
  backingStore: ReturnType<typeof createCheckoutPendingStore>,
  pending: PendingCheckoutPayment | null,
  setPending: (payment: PendingCheckoutPayment | null) => void,
): CheckoutPendingStore {
  return {
    read: () => pending ?? backingStore.read(),
    remember: (payment) => {
      backingStore.remember(payment)
      setPending(payment)
    },
    clear: () => {
      backingStore.clear()
      setPending(null)
    },
    sessionPayment: () => backingStore.sessionPayment(),
  }
}

export function useMcpCheckoutState(deps: McpCheckoutDeps) {
  const { account, signerAddress, smartWalletClient } = useWalletContext()
  const { sendOps, ready } = useSmartWalletOps()
  const { balance: usdcBalanceStr } = useUsdcBalance(base, account)

  const [backingStore] = useState(() =>
    createCheckoutPendingStore(() => localStorage, deps.storageKey),
  )
  const [pending, setPending] = useState<PendingCheckoutPayment | null>(() => backingStore.read())
  const [result, setResult] = useState<McpCheckoutQuoteResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  const wallet = checkoutPaymentWallet(account, signerAddress)
  const pendingStore = reactPendingStore(backingStore, pending, setPending)

  return {
    deps,
    result,
    setResult,
    error,
    setError,
    busy,
    setBusy,
    inFlight,
    price: paymentRequiredPrice(result),
    wallet,
    sendOps,
    getCallsStatus: checkoutGetCallsStatus(smartWalletClient),
    pendingStore,
    setPending,
    balanceUsdc6: deps.parseBalance(usdcBalanceStr),
    canSend: Boolean(wallet && ready),
  }
}
