import { createFileRoute } from '@tanstack/react-router'
import { encodeFunctionData, parseAbi, parseUnits, type Address, type Hex } from 'viem'
import { PixelsLogo } from '@/components/brand/pixels-logo'
import { Button } from '@/components/ui/button'
import { USDC_BASE_ADDRESS, USDC_DECIMALS } from '@/config/metoken'
import { useWalletContext } from '@/context/wallet-context'
import type { SmartWalletOp } from '@/hooks/use-smart-wallet-ops'
import {
  CheckoutActions,
  CheckoutFeedback,
  QuoteSummary,
} from '@/routes/oauth/checkout-payment-panel'
import type { ConfirmedCheckoutPayment, PendingCheckoutPayment } from '@/routes/oauth/checkout-payment'
import { useMcpCheckout } from '@/routes/oauth/use-mcp-checkout'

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

type CheckoutPayableDisplay = Pick<CheckoutPrice, 'quotedUsdc6' | 'treasury'> & { status: 'payment_required' }

function buildUsdcTransferOp(amountUsdc6: bigint, recipient: Address): SmartWalletOp {
  if (amountUsdc6 <= 0n) {
    throw new Error('USDC payment amount must be positive')
  }
  const data = encodeFunctionData({
    abi: ERC20_TRANSFER_ABI,
    functionName: 'transfer',
    args: [recipient, amountUsdc6],
  }) as Hex
  return { target: USDC_BASE_ADDRESS, data, value: 0n }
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

function priceDetailsChanged(displayed: CheckoutPayableDisplay, latest: CheckoutPayableDisplay): boolean {
  return (
    latest.quotedUsdc6 !== displayed.quotedUsdc6 ||
    latest.treasury.toLowerCase() !== displayed.treasury.toLowerCase()
  )
}

async function refreshPayableCheckoutPrice(
  displayed: CheckoutPayableDisplay,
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

function CheckoutPayment({ quoteId, userId }: { quoteId: string; userId: string }) {
  const { getAccessToken } = useWalletContext()
  const storageKey = `pixels:mcp-checkout-usdc:${userId}:${quoteId}`

  const checkout = useMcpCheckout({
    storageKey,
    parseBalance: parseUsdcBalanceToUsdc6,
    checkoutLock: (operation) => checkoutLock(storageKey, operation),
    errorText,
    requestCheckout: (details) => requestCheckout(quoteId, getAccessToken, details),
    resolvePayablePrice: (displayed, paymentWallet, onPriceChange) =>
      refreshPayableCheckoutPrice(displayed, () =>
        requestCheckout(quoteId, getAccessToken, { wallet: paymentWallet }),
      onPriceChange),
    buildTransferOp: (price) => buildUsdcTransferOp(BigInt(price.quotedUsdc6), price.treasury),
  })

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