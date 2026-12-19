import type { ConfirmedCheckoutPayment, PendingCheckoutPayment } from '@/routes/oauth/checkout-payment'
import type { SmartWalletOp } from '@/hooks/use-smart-wallet-ops'

export type McpCheckoutQuoteResult =
  | { status: 'funded'; tool: string; expiresAtMs: number }
  | {
      status: 'payment_required'
      asset: 'USDC'
      tool: string
      expiresAtMs: number
      quotedUsdc6: number
      treasury: `0x${string}`
    }

export type McpCheckoutPrice = Extract<McpCheckoutQuoteResult, { status: 'payment_required' }>
type PaymentWallet = Pick<PendingCheckoutPayment, 'signer' | 'payer'>

export type McpCheckoutDeps = {
  storageKey: string
  parseBalance: (balance: string | null) => bigint | null
  requestCheckout: (
    details: { payment?: ConfirmedCheckoutPayment; wallet?: PaymentWallet },
  ) => Promise<McpCheckoutQuoteResult>
  resolvePayablePrice: (
    displayed: McpCheckoutPrice,
    wallet: PaymentWallet | undefined,
    onPriceChange: (latest: McpCheckoutPrice) => void,
  ) => Promise<McpCheckoutQuoteResult>
  buildTransferOp: (price: McpCheckoutPrice) => SmartWalletOp
  checkoutLock: (operation: () => Promise<void>) => Promise<void>
  errorText: (failure: unknown) => string
}
