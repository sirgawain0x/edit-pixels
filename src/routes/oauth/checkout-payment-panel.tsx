import { Button } from '@/components/ui/button'
import type { PendingCheckoutPayment } from '@/routes/oauth/checkout-payment'

type CheckoutPrice = {
  tool: string
  quotedUsdc6: number
}

export type CheckoutUiState = {
  busy: boolean
  canSend: boolean
  price: CheckoutPrice | null
  balanceUsdc6: bigint | null
  pending: PendingCheckoutPayment | null
  error: string | null
  pay: () => void
  verify: (payment: PendingCheckoutPayment) => void
  showPrice: () => void
}

function formatUsdc6(usdc6: number): string {
  return `$${(usdc6 / 1_000_000).toFixed(2)} USDC`
}

export function QuoteSummary({ price }: { price: CheckoutPrice }) {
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

export function CheckoutFeedback({ error, busy }: { error: string | null; busy: boolean }) {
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

function PayButton({ checkout }: { checkout: CheckoutUiState }) {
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

function PendingVerifyActions({ checkout }: { checkout: CheckoutUiState }) {
  const { pending, busy } = checkout
  if (!pending) return null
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

function PayAndQuoteActions({ checkout }: { checkout: CheckoutUiState }) {
  const { busy, price, canSend } = checkout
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

export function CheckoutActions({ checkout }: { checkout: CheckoutUiState }) {
  if (checkout.pending) return <PendingVerifyActions checkout={checkout} />
  return <PayAndQuoteActions checkout={checkout} />
}