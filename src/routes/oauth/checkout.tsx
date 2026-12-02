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

async function requestCheckout(
  quoteId: string,
  getAccessToken: () => Promise<string | null>,
  {
    payment,
    wallet,
  }: { payment?: PendingPayment; wallet?: Pick<PendingPayment, 'signer' | 'payer'> },
): Promise<CheckoutResult> {
  const token = await getAccessToken()
  if (!token) throw new Error('Sign in to load this checkout.')
  const response = await fetch('/api/oauth-checkout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
    body: JSON.stringify({ quoteId, payment, wallet }),
  })
  if (response.status === 401) throw new Error('Your session expired. Sign in again to continue.')
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) {
    const message = typeof data?.error === 'string' ? checkoutErrors[data.error] : undefined
    throw new Error(message ?? 'Checkout is temporarily unavailable. Try again.')
  }
  return data as CheckoutResult
}

function readPendingPayment(key: string): PendingPayment | null {
  try {
    const value = localStorage.getItem(key)
    return value ? (JSON.parse(value) as PendingPayment) : null
  } catch {
    return null
  }
}

function CheckoutPayment({ quoteId, userId }: { quoteId: string; userId: string }) {
  const { account, signerAddress, getAccessToken } = useWalletContext()
  const { sendOps, ready } = useSmartWalletOps()
  const { balance } = useCrtvaiBalance(account)
  const storageKey = `pixels:mcp-checkout:${userId}:${quoteId}`
  const [pending, setPending] = useState(() => readPendingPayment(storageKey))
  const [result, setResult] = useState<CheckoutResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      if (navigator.locks) await navigator.locks.request(storageKey, operation)
      else await operation()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Checkout failed. Try again.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function confirmPayment(payment: PendingPayment) {
    const next = await requestCheckout(quoteId, getAccessToken, { payment })
    if (next.status !== 'funded')
      throw new Error('The transfer has not been applied. Retry verification.')
    try {
      localStorage.removeItem(storageKey)
    } catch {
      // A retained receipt is safe to verify again.
    }
    setPending(null)
    setResult(next)
  }

  async function pay() {
    const previous = pending ?? readPendingPayment(storageKey)
    if (previous) {
      setPending(previous)
      return confirmPayment(previous)
    }
    if (result?.status !== 'payment_required' || !account || !signerAddress || !ready) return
    if (result.expiresAtMs <= Date.now()) {
      setResult(null)
      throw new Error('The CRTVAI price expired. Refresh the price before paying.')
    }
    const latest = await requestCheckout(quoteId, getAccessToken, {
      wallet: { signer: signerAddress, payer: account },
    })
    if (latest.status === 'funded') {
      setResult(latest)
      return
    }
    if (result.expiresAtMs <= Date.now() || result.treasury !== latest.treasury) {
      setResult(latest)
      throw new Error('The price changed. Review the updated price before paying.')
    }
    // Make sure retry storage is available before asking the wallet to transfer funds.
    localStorage.setItem(storageKey, 'null')
    const { txHash } = await sendOps([
      buildCrtvaiTransferOp(BigInt(result.proof.minCrtvaiWei), result.treasury),
    ])
    const payment = { txHash, signer: signerAddress, payer: account, proof: result.proof }
    setPending(payment)
    localStorage.setItem(storageKey, JSON.stringify(payment))
    await confirmPayment(payment)
  }

  if (result?.status === 'funded') {
    return (
      <p role="status">
        Your account is funded. Return to your AI app to confirm the render or request a fresh quote
        if the original has expired.
      </p>
    )
  }

  const price = result?.status === 'payment_required' ? BigInt(result.proof.minCrtvaiWei) : null
  const insufficient = price !== null && balance !== null && balance < price
  const enoughFunds = price !== null && !insufficient

  return (
    <div className="flex flex-col gap-4">
      {result?.status === 'payment_required' && (
        <div>
          <p>
            {result.tool === 'generate_video_clip'
              ? 'HD video clip'
              : 'Creative Director music video'}
          </p>
          <p className="break-all font-medium">
            {formatUnits(BigInt(result.proof.minCrtvaiWei), CRTVAI_DECIMALS)} CRTVAI
          </p>
          <p className="text-sm text-muted-foreground">
            Compute estimate ${(result.quotedUsdc6 / 1_000_000).toFixed(2)}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {pending ? (
        <Button disabled={busy} onClick={() => void run(() => confirmPayment(pending))}>
          Verify existing payment
        </Button>
      ) : (
        <>
          {insufficient && (
            <p className="text-sm text-muted-foreground">Your wallet has insufficient CRTVAI.</p>
          )}
          {price !== null && (
            <Button
              disabled={busy || !enoughFunds || !ready || !account || !signerAddress}
              onClick={() => void run(pay)}
            >
              Pay with CRTVAI
            </Button>
          )}
          <Button
            variant={price === null ? 'default' : 'outline'}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const wallet =
                  account && signerAddress ? { signer: signerAddress, payer: account } : undefined
                setResult(await requestCheckout(quoteId, getAccessToken, { wallet }))
              })
            }
          >
            {price === null ? 'Show price' : 'Refresh price'}
          </Button>
        </>
      )}
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Processing checkout…
        </p>
      )}
    </div>
  )
}

function CheckoutRoute() {
  const { quote } = Route.useSearch()
  const { ready, authenticated, user, connect } = useWalletContext()

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-12">
      <PixelsLogo className="h-7 w-fit" />
      <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6">
        <h1 className="text-xl font-semibold">Creative Pixels checkout</h1>
        {!quote ? (
          <p>This checkout link is missing a valid quote.</p>
        ) : !ready ? (
          <p role="status">Loading your Pixels account…</p>
        ) : !authenticated || !user ? (
          <Button onClick={() => void connect()}>Sign in to continue</Button>
        ) : (
          <CheckoutPayment key={`${user.id}:${quote}`} quoteId={quote} userId={user.id} />
        )}
      </section>
    </main>
  )
}
