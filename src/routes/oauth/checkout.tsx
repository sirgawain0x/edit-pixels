import { useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { formatUnits } from 'viem'
import { PixelsLogo } from '@/components/brand/pixels-logo'
import { Button } from '@/components/ui/button'
import { CRTVAI_DECIMALS } from '@/config/metoken'
import { useWalletContext } from '@/context/wallet-context'
import { useCrtvaiBalance } from '@/hooks/use-crtvai-balance'
import { useSmartWalletOps } from '@/hooks/use-smart-wallet-ops'
import { buildCrtvaiTransferOp } from '@/shared/web3/build-metoken-payment-op'

export const Route = createFileRoute('/oauth/checkout')({
  validateSearch: (search: Record<string, unknown>) => ({
    quote:
      typeof search.quote === 'string' && /^[a-f0-9]{64}$/.test(search.quote) ? search.quote : '',
  }),
  component: CheckoutRoute,
})

type CheckoutTool = 'generate_video_clip' | 'direct_music_video'
interface PriceProof {
  signature: string
  minCrtvaiWei: string
  expiresAtMs: number
  slippageBps: number
}

type CheckoutResult =
  | {
      status: 'funded'
      tool: CheckoutTool
      expiresAtMs: number
    }
  | {
      status: 'payment_required'
      tool: CheckoutTool
      expiresAtMs: number
      quotedUsdc6: number
      treasury: `0x${string}`
      proof: PriceProof
    }

interface PendingPayment {
  txHash: string
  signer: string
  payer: string
  proof: PriceProof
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

type PaymentWallet = Pick<PendingPayment, 'signer' | 'payer'>
type CheckoutPrice = Extract<CheckoutResult, { status: 'payment_required' }>

function checkoutErrorMessage(status: number, code?: string): string {
  if (status === 401) return 'Your session expired. Sign in again to continue.'
  return checkoutErrors[code ?? ''] ?? 'Checkout is temporarily unavailable. Try again.'
}

async function requestCheckout(
  quoteId: string,
  getAccessToken: () => Promise<string | null>,
  details: { payment?: PendingPayment; wallet?: PaymentWallet },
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

function readPendingPayment(key: string): PendingPayment | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as PendingPayment | null
  } catch {
    return null
  }
}

function clearPendingPayment(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // A retained receipt is safe to verify again.
  }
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

async function recheckPrice(
  displayed: CheckoutPrice,
  refresh: () => Promise<CheckoutResult>,
): Promise<CheckoutResult> {
  const latest = await refresh()
  if (latest.status === 'funded') return latest
  if (displayed.expiresAtMs <= Date.now() || displayed.treasury !== latest.treasury) return latest
  return displayed
}

function useCheckout(quoteId: string, userId: string) {
  const { account, signerAddress, getAccessToken } = useWalletContext()
  const { sendOps, ready } = useSmartWalletOps()
  const { balance } = useCrtvaiBalance(account)
  const wallet = linkedWallet(account, signerAddress)
  const storageKey = `pixels:mcp-checkout:${userId}:${quoteId}`
  const [pending, setPending] = useState(() => readPendingPayment(storageKey))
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

  async function confirmPayment(payment: PendingPayment) {
    const next = await requestCheckout(quoteId, getAccessToken, { payment })
    if (next.status !== 'funded')
      throw new Error('The transfer has not been applied. Retry verification.')
    clearPendingPayment(storageKey)
    setPending(null)
    setResult(next)
  }

  async function transfer(paymentWallet: PaymentWallet, reviewedPrice: CheckoutPrice) {
    // Make sure retry storage is available before asking the wallet to transfer funds.
    localStorage.setItem(storageKey, 'null')
    const { txHash } = await sendOps([
      buildCrtvaiTransferOp(BigInt(reviewedPrice.proof.minCrtvaiWei), reviewedPrice.treasury),
    ])
    const payment = { ...paymentWallet, txHash, proof: reviewedPrice.proof }
    setPending(payment)
    localStorage.setItem(storageKey, JSON.stringify(payment))
    await confirmPayment(payment)
  }

  async function payReviewedPrice() {
    if (!price || !wallet) return
    const reviewed = await recheckPrice(price, fetchPrice)
    if (reviewed !== price) {
      setResult(reviewed)
      return
    }
    await transfer(wallet, price)
  }

  async function pay() {
    const previous = pending ?? readPendingPayment(storageKey)
    if (!previous) return payReviewedPrice()
    setPending(previous)
    await confirmPayment(previous)
  }

  return {
    result,
    pending,
    busy,
    error,
    price,
    balance,
    canSend: Boolean(wallet && ready),
    pay: () => run(pay),
    verify: (payment: PendingPayment) => run(() => confirmPayment(payment)),
    showPrice: () => run(async () => setResult(await fetchPrice())),
  }
}

function QuoteSummary({ price }: { price: CheckoutPrice }) {
  return (
    <div>
      <p>
        {price.tool === 'generate_video_clip' ? 'HD video clip' : 'Creative Director music video'}
      </p>
      <p className="break-all font-medium">
        {formatUnits(BigInt(price.proof.minCrtvaiWei), CRTVAI_DECIMALS)} CRTVAI
      </p>
      <p className="text-sm text-muted-foreground">
        Compute estimate ${(price.quotedUsdc6 / 1_000_000).toFixed(2)}
      </p>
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

function canAffordPrice(price: CheckoutPrice | null, balance: bigint | null): boolean {
  if (!price || balance === null) return true
  return balance >= BigInt(price.proof.minCrtvaiWei)
}

function PayButton({ checkout }: { checkout: ReturnType<typeof useCheckout> }) {
  const { busy, canSend, price, balance } = checkout
  if (!price) return null
  if (!canAffordPrice(price, balance)) {
    return <p className="text-sm text-muted-foreground">Your wallet has insufficient CRTVAI.</p>
  }
  return (
    <Button disabled={busy || !canSend} onClick={() => void checkout.pay()}>
      Pay with CRTVAI
    </Button>
  )
}

function CheckoutActions({ checkout }: { checkout: ReturnType<typeof useCheckout> }) {
  const { pending, busy, price } = checkout
  if (pending) {
    return (
      <Button disabled={busy} onClick={() => void checkout.verify(pending)}>
        Verify existing payment
      </Button>
    )
  }
  return (
    <>
      <PayButton checkout={checkout} />
      <Button
        variant={price ? 'outline' : 'default'}
        disabled={busy}
        onClick={() => void checkout.showPrice()}
      >
        {price ? 'Refresh price' : 'Show price'}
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
