import { metric } from '@vercel/functions'
import type { Hex } from 'viem'
import { z } from 'zod'
import {
  forwardOAuthServerRequest,
  OAUTH_NO_STORE_HEADERS,
  withVerifiedOAuthAccount,
} from './_oauth-privy.js'
import { claimPaymentTxLogForPurpose, isPaymentLedgerReady } from './_payment-ledger.js'
import { assertPaymentPayerMatchesSigner } from './_pixels-payment-payer.js'
import { verifyBaseUsdcPayment } from './_pixels-usdc-payment.js'
import { checkPixelsRateLimits } from './_rate-limit.js'
import { getDirectorTreasury } from './director-billing.js'

const QUOTE_TIER = 'mcp-compute-usdc'
const SETTLEMENT_GRACE_MS = 120_000
const REDEMPTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

const address = z.custom<`0x${string}`>(
  (value) => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value),
)
const wallet = z.object({ signer: address, payer: address })
const checkoutRequest = z.object({
  wallet: wallet.optional(),
  quoteId: z.string().regex(/^[a-f0-9]{64}$/),
  payment: z
    .object({
      txHash: z.string().regex(/^0x[0-9a-f]{64}$/i),
      signer: address,
      payer: address,
    })
    .optional(),
})

const computeQuote = z.object({
  quoteId: z.string(),
  tool: z.enum(['generate_video_clip', 'direct_music_video']),
  quotedUsdc6: z.number().int().positive(),
  availableUsdc6: z.number().int().nonnegative(),
  createdAtMs: z.number().int().positive(),
  expiresAtMs: z.number().int().positive(),
  consumed: z.boolean(),
})

type CheckoutInput = z.infer<typeof checkoutRequest>
type ComputeQuote = z.infer<typeof computeQuote>

function checkoutResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: OAUTH_NO_STORE_HEADERS })
}

function ownsPaymentWallet(
  walletAddresses: readonly string[],
  paymentWallet: z.infer<typeof wallet>,
): boolean {
  return (
    walletAddresses.some((addr) => addr.toLowerCase() === paymentWallet.signer.toLowerCase()) &&
    assertPaymentPayerMatchesSigner(paymentWallet.payer, paymentWallet.signer).ok
  )
}

function quotePayment(
  quote: ComputeQuote,
  walletAddresses: readonly string[],
  paymentWallet?: z.infer<typeof wallet>,
): Response {
  if (quote.consumed || quote.availableUsdc6 >= quote.quotedUsdc6) {
    return checkoutResponse({ status: 'funded', tool: quote.tool, expiresAtMs: quote.expiresAtMs })
  }
  if (!paymentWallet || !ownsPaymentWallet(walletAddresses, paymentWallet)) {
    return checkoutResponse({ error: 'wallet_mismatch' }, 403)
  }
  if (quote.expiresAtMs <= Date.now()) return checkoutResponse({ error: 'quote_expired' }, 409)
  const treasury = getDirectorTreasury()
  if (!treasury) return checkoutResponse({ error: 'checkout_unavailable' }, 503)
  return checkoutResponse({
    status: 'payment_required',
    asset: 'USDC',
    tool: quote.tool,
    quotedUsdc6: quote.quotedUsdc6,
    treasury,
    expiresAtMs: quote.expiresAtMs,
  })
}

function isInsideQuoteWindow(blockTimestampMs: number, quote: ComputeQuote): boolean {
  return (
    blockTimestampMs >= quote.createdAtMs - 2000 &&
    blockTimestampMs <= quote.expiresAtMs + SETTLEMENT_GRACE_MS
  )
}

function validatePaymentTarget(
  payment: NonNullable<CheckoutInput['payment']>,
  quote: ComputeQuote,
  walletAddresses: readonly string[],
): `0x${string}` | Response {
  if (!ownsPaymentWallet(walletAddresses, payment)) {
    return checkoutResponse({ error: 'wallet_mismatch' }, 403)
  }
  if (Date.now() - quote.createdAtMs >= REDEMPTION_WINDOW_MS) {
    return checkoutResponse({ error: 'invalid_payment_quote' }, 400)
  }
  const treasury = getDirectorTreasury()
  return treasury ?? checkoutResponse({ error: 'checkout_unavailable' }, 503)
}

async function verifyAndClaim(
  payment: NonNullable<CheckoutInput['payment']>,
  quote: ComputeQuote,
  account: { privyUserId: string; walletAddresses: readonly string[] },
): Promise<string | Response> {
  const treasury = validatePaymentTarget(payment, quote, account.walletAddresses)
  if (typeof treasury !== 'string') return treasury

  const txHash = payment.txHash.toLowerCase() as Hex
  const receipt = await verifyBaseUsdcPayment({
    txHash,
    payer: payment.payer,
    verifiedSignerAddress: payment.signer,
    treasuryAddress: treasury,
    minAmountUsdc6: BigInt(quote.quotedUsdc6),
  })
  if (!receipt.ok) {
    return checkoutResponse({ error: 'payment_not_verified', reason: receipt.reason }, 402)
  }
  if (!isInsideQuoteWindow(receipt.blockTimestampMs, quote)) {
    return checkoutResponse({ error: 'payment_outside_quote_window' }, 402)
  }
  const claim = await claimPaymentTxLogForPurpose(txHash, receipt.logIndex, {
    wallet: account.privyUserId,
    purpose: `${QUOTE_TIER}:${quote.quoteId}`,
  })
  return claim.ok
    ? `${txHash}:${receipt.logIndex}`
    : checkoutResponse({ error: 'payment_already_used', reason: claim.reason }, 409)
}

async function processVerifiedCheckout(
  account: { privyUserId: string; walletAddresses: readonly string[] },
  serverConfig: Parameters<typeof forwardOAuthServerRequest>[0],
  data: CheckoutInput,
): Promise<Response> {
  const { quoteId, payment } = data
  const path = `/oauth/internal/checkout/${quoteId}`
  const body = { privyUserId: account.privyUserId }
  const result = await forwardOAuthServerRequest(serverConfig, path, { method: 'POST', body })
  if (!result.ok) return result
  const quote = computeQuote.parse(await result.json())
  if (quote.quoteId !== quoteId || !isPaymentLedgerReady()) {
    return checkoutResponse({ error: 'checkout_unavailable' }, 503)
  }
  if (!payment) return quotePayment(quote, account.walletAddresses, data.wallet)

  const paymentId = await verifyAndClaim(payment, quote, account)
  if (typeof paymentId !== 'string') return paymentId
  const funded = await forwardOAuthServerRequest(serverConfig, path, {
    method: 'POST',
    body: { ...body, paymentId },
  })
  if (!funded.ok) return funded
  return checkoutResponse({ status: 'funded', tool: quote.tool, expiresAtMs: quote.expiresAtMs })
}

export async function POST(request: Request): Promise<Response> {
  const startedAt = performance.now()
  let outcome = 'unavailable'
  try {
    const response = await withVerifiedOAuthAccount(request, async ({ account, serverConfig }) => {
      const parsed = checkoutRequest.safeParse(await request.json().catch(() => null))
      if (!parsed.success) return checkoutResponse({ error: 'invalid_checkout_request' }, 400)
      const limited = await checkPixelsRateLimits(request, 'quote', {
        identity: account.privyUserId,
      })
      if (limited) return limited
      return processVerifiedCheckout(account, serverConfig, parsed.data)
    })
    outcome = response.ok ? 'success' : response.status < 500 ? 'rejected' : 'unavailable'
    return response
  } catch {
    return checkoutResponse({ error: 'checkout_unavailable' }, 503)
  } finally {
    metric('mcp_checkout.requests', 1, { outcome })
    metric('mcp_checkout.duration_ms', performance.now() - startedAt, { outcome })
  }
}
