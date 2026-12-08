import { useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { encodeFunctionData, parseAbi, parseUnits, type Address, type Hex } from 'viem'
import { base } from 'viem/chains'
import { PixelsLogo } from '@/components/brand/pixels-logo'
import { Button } from '@/components/ui/button'
import { USDC_BASE_ADDRESS, USDC_DECIMALS } from '@/config/metoken'
import { useWalletContext } from '@/context/wallet-context'
import { useSmartWalletOps, type SmartWalletOp } from '@/hooks/use-smart-wallet-ops'
import { useUsdcBalance } from '@/hooks/use-usdc-balance'
import {
  createCheckoutPendingStore,
  hasCheckoutPaymentPending,
  payCheckoutUsdcTransfer,
  preflightCheckoutPaymentStorage,
  resolveCheckoutPaymentTxHash,
  shouldClearCheckoutPendingOnError,
  type ConfirmedCheckoutPayment,
  type PendingCheckoutPayment,
} from '@/routes/oauth/checkout-payment'

export const Route = createFileRoute('/oauth/checkout')({
  validateSearch: (search: Record<string, unknown>) => ({
    quote:
      typeof search.quote === 'string' && /^[a-f0-9]{64}$/.test(search.quote) ? search.quote : '',
  }),
  component: CheckoutRoute,
})

const ERC20_TRANSFER_ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
])

type CheckoutTool = 'generate_video_clip' | 'direct_music_video'

type CheckoutResult =
  | {
      status: 'funded'
      tool: CheckoutTool
      expiresAtMs: number
    }
  | {
      status: 'payment_required'
      asset: 'USDC'
      tool: CheckoutTool
      expiresAtMs: number
      quotedUsdc6: number
      treasury: `0x${string}`
    }

const checkoutErrors: Record<string, string> = {
  checkout_not_found: 'This quote is unavailable for the signed-in account.',
  quote_expired: 'This quote has expired. Ask your AI app for a new quote.',
  wallet_mismatch: 'The payment wallet does not belong to this Pixels account.',
  payment_not_verified:
    'The transfer is not verified yet. Retry verification without paying again.',
  payment_already_used: 'This transfer has already been used.',
  payment_already_applied: 'This transfer was already applied to another checkout.',
  invalid_payment_quote: 'This payment quote could not be verified.',
  payment_outside_quote_window: 'The transfer was mined outside its quote window.',
}

type PaymentWallet = Pick<PendingCheckoutPayment, 'signer' | 'payer'>
type CheckoutPrice = Extract<CheckoutResult, { status: 'payment_required' }>

function buildUsdcTransferOp(amountUsdc6: bigint, recipient: Address): SmartWalletOp {
  if (amountUsdc6 <= 0n) {
    throw new Error('USDC payment amount must be positive')
  }
  const data = encodeFunctionData({
    abi: ERC20_TRANSFER_ABI,
    functionName: 'transfer',
    args: [recipient, amountUsdc6],
  }) as Hex
  return {
    target: USDC_BASE_ADDRESS,
    data,
    value: 0n,
  }
}

function formatUsdc6(usdc6: number): string {
  return `$${(usdc6 / 1_000_000).toFixed(2)} USDC`
}

function checkoutErrorMessage(status: number, code?: string): string {
  if (status === 401) return 'Your session expired. Sign in again to continue.'
  return checkoutErrors[code ?? ''] ?? 'Checkout is temporarily unavailable. Try again.'
}

async function requestCheckout(
  quoteId: string,
  getAccessToken: () => Promise<string | null>,
  details: { payment?: ConfirmedCheckoutPayment; wallet?: PaymentWallet },
): Promise<CheckoutResult> {
  const token = await getAccessToken()
  if (!token) throw new Error('Sign in to load this checkout.')
  const response = await fetch('/api/oauth-checkout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
    body: JSON.stringify({ quoteId, ...details }),
  })
  if (response.ok) return response.json() as Promise<CheckoutResult>
  const data = (await response.json().catch(() => ({}))) as { error?: string }
  throw new Error(checkoutErrorMessage(response.status, data.error))
}

function linkedWallet(payer?: string | null, signer?: string | null): PaymentWallet | undefined {
  return payer && signer ? { payer, signer } : undefined
}

async function checkoutLock(key: string, operation: () => Promise<void>): Promise<void> {
  await (navigator.locks ? navigator.locks.request(key, operation) : operation())
}

function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : 'Checkout failed. Try again.'
}

function parseUsdcBalanceToUsdc6(balance: string | null): bigint | null {
  if (balance === null) return null
  try {
    return parseUnits(balance, USDC_DECIMALS)
  } catch {
    return null
  }
}

function priceDetailsChanged(displayed: CheckoutPrice, latest: CheckoutPrice): boolean {
  return (
    latest.quotedUsdc6 !== displayed.quotedUsdc6 ||
    latest.treasury.toLowerCase() !== displayed.treasury.toLowerCase()
  )
}

async function resolvePayablePrice(
  displayed: CheckoutPrice,
  refresh: () => Promise<CheckoutResult>,
  onPriceChange: (latest: CheckoutPrice) => void,
): Promise<CheckoutResult> {
  const latest = await refresh()
  if (latest.status === 'funded') return latest
  if (priceDetailsChanged(displayed, latest)) {
    onPriceChange(latest)
    throw new Error(
      'Checkout details changed. Review the updated amount and click Pay with USDC again.',
    )
  }
  return latest
}

function useCheckout(quoteId: string, userId: string) {
  const { account, signerAddress, getAccessToken, smartWalletClient } = useWalletContext()
  const { sendOps, ready } = useSmartWalletOps()
  const { balance: usdcBalanceStr } = useUsdcBalance(base, account)
  const balanceUsdc6 = parseUsdcBalanceToUsdc6(usdcBalanceStr)
  const wallet = linkedWallet(account, signerAddress)
  const storageKey = `pixels:mcp-checkout-usdc:${userId}:${quoteId}`
  const [pendingStore] = useState(() => createCheckoutPendingStore(localStorage, storageKey))
  const [pending, setPending] = useState(() => pendingStore.read())
  const [result, setResult] = useState<CheckoutResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const fetchPrice = () => requestCheckout(quoteId, getAccessToken, { wallet })
  const price = result?.status === 'payment_required' ? result : null

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await checkoutLock(storageKey, operation)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  function forgetPending() {
    pendingStore.clear()
    setPending(null)
  }

  function rememberPending(payment: PendingCheckoutPayment) {
    pendingStore.remember(payment)
    setPending(payment)
  }

  function currentPending(): PendingCheckoutPayment | null {
    return pending ?? pendingStore.read()
  }

  async function paymentReadyForServer(
    payment: PendingCheckoutPayment,
  ): Promise<ConfirmedCheckoutPayment> {
    if (payment.txHash) return payment as ConfirmedCheckoutPayment
    if (!smartWalletClient) throw new Error('Smart wallet not ready')
    try {
      const resolved = await resolveCheckoutPaymentTxHash(payment, (callId) =>
        smartWalletClient.getCallsStatus({ id: callId }),
      )
      rememberPending(resolved)
      return resolved
    } catch (error) {
      if (shouldClearCheckoutPendingOnError(error)) forgetPending()
      throw error
    }
  }

  async function confirmPayment(payment: PendingCheckoutPayment) {
    const confirmed = await paymentReadyForServer(payment)
    const next = await requestCheckout(quoteId, getAccessToken, { payment: confirmed })
    if (next.status !== 'funded') {
      throw new Error('The transfer has not been applied. Retry verification.')
    }
    forgetPending()
    setResult(next)
  }

  async function transfer(paymentWallet: PaymentWallet, reviewedPrice: CheckoutPrice) {
    preflightCheckoutPaymentStorage(localStorage, storageKey)
    try {
      const payment = await payCheckoutUsdcTransfer({
        paymentWallet,
        buildOp: () =>
          buildUsdcTransferOp(BigInt(reviewedPrice.quotedUsdc6), reviewedPrice.treasury),
        sendOps,
        onSubmitted: rememberPending,
      })
      rememberPending(payment)
      await confirmPayment(payment)
    } catch (error) {
      if (shouldClearCheckoutPendingOnError(error)) forgetPending()
      throw error
    }
  }

  async function payReviewedPrice() {
    if (!price || !wallet) return
    const next = await resolvePayablePrice(price, fetchPrice, setResult)
    setResult(next)
    if (next.status === 'payment_required') await transfer(wallet, next)
  }

  async function pay() {
    const previous = currentPending()
    if (!hasCheckoutPaymentPending(previous)) return payReviewedPrice()
    setPending(previous)
    await confirmPayment(previous)
  }

  const displayedPending = currentPending()

  return {
    result,
    pending: hasCheckoutPaymentPending(displayedPending) ? displayedPending : null,
    busy,
    error,
    price,
    balanceUsdc6,
    canSend: Boolean(wallet && ready),
    pay: () => run(pay),
    verify: (payment: PendingCheckoutPayment) => run(() => confirmPayment(payment)),
    showPrice: () => run(async () => setResult(await fetchPrice())),
  }
}

function QuoteSummary({ price }: { price: CheckoutPrice }) {
  return (
    <div>
      <p>
        {price.tool === 'generate_video_clip' ? 'HD video clip' : 'Creative Director music video'}
      </p>
      <p className="break-all font-medium">{formatUsdc6(price.quotedUsdc6)}</p>
      <p className="text-sm text-muted-foreground">Settles in USDC on Base</p>
    </div>
  )
}

function CheckoutFeedback({ error, busy }: { error: string | null; busy: boolean }) {
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Processing checkout…
        </p>
      )}
    </>
  )
}

function canAffordPrice(price: CheckoutPrice | null, balanceUsdc6: bigint | null): boolean {
  if (!price || balanceUsdc6 === null) return true
  return balanceUsdc6 >= BigInt(price.quotedUsdc6)
}

function PayButton({ checkout }: { checkout: ReturnType<typeof useCheckout> }) {
  const { busy, canSend, price, balanceUsdc6 } = checkout
  if (!price) return null
  if (!canAffordPrice(price, balanceUsdc6)) {
    return <p className="text-sm text-muted-foreground">Your wallet has insufficient USDC.</p>
  }
  return (
    <Button disabled={busy || !canSend} onClick={() => void checkout.pay()}>
      Pay with USDC
    </Button>
  )
}

function priceButtonLabel(canSend: boolean, hasPrice: boolean): string {
  if (!canSend) return 'Loading wallet…'
  return hasPrice ? 'Refresh price' : 'Show price'
}

function CheckoutActions({ checkout }: { checkout: ReturnType<typeof useCheckout> }) {
  const { pending, busy, price, canSend } = checkout
  if (pending) {
    const awaitingConfirmation = !pending.txHash && Boolean(pending.callId)
    return (
      <>
        {awaitingConfirmation && (
          <p role="status" className="text-sm text-muted-foreground">
            Payment submitted — waiting for Base confirmation. Use verify below instead of paying
            again.
          </p>
        )}
        <Button disabled={busy} onClick={() => void checkout.verify(pending)}>
          Verify existing payment
        </Button>
      </>
    )
  }
  return (
    <>
      <PayButton checkout={checkout} />
      <Button
        variant={price ? 'outline' : 'default'}
        disabled={busy || !canSend}
        onClick={() => void checkout.showPrice()}
      >
        {priceButtonLabel(canSend, Boolean(price))}
      </Button>
    </>
  )
}

function CheckoutPayment({ quoteId, userId }: { quoteId: string; userId: string }) {
  const checkout = useCheckout(quoteId, userId)
  if (checkout.result?.status === 'funded') {
    return (
      <p role="status">
        Your account is funded. Return to your AI app to confirm the render or request a fresh quote
        if the original has expired.
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      {checkout.price && <QuoteSummary price={checkout.price} />}
      <CheckoutFeedback busy={checkout.busy} error={checkout.error} />
      <CheckoutActions checkout={checkout} />
    </div>
  )
}

function CheckoutAccount({ quote }: { quote: string }) {
  const { ready, authenticated, user, connect } = useWalletContext()
  if (!ready) return <p role="status">Loading your Pixels account…</p>
  if (!authenticated || !user)
    return <Button onClick={() => void connect()}>Sign in to continue</Button>
  return <CheckoutPayment key={`${user.id}:${quote}`} quoteId={quote} userId={user.id} />
}

function CheckoutRoute() {
  const { quote } = Route.useSearch()
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-12">
      <PixelsLogo className="h-7 w-fit" />
      <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6">
        <h1 className="text-xl font-semibold">Creative Pixels checkout</h1>
        {quote ? (
          <CheckoutAccount quote={quote} />
        ) : (
          <p>This checkout link is missing a valid quote.</p>
        )}
      </section>
    </main>
  )
}
