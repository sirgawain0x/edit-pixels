import { metric } from '@vercel/functions'
import { z } from 'zod'
import {
  isQuoteSigningConfigured,
  quoteCrtvaiForUsdc6,
  verifyQuoteSignature,
} from './_metoken-curve-quote.js'
import {
  METOKEN_QUOTE_EXPIRY_SECONDS,
  METOKEN_QUOTE_SETTLEMENT_GRACE_SECONDS,
} from './_metoken-curve-config.js'
import {
  forwardOAuthServerRequest,
  OAUTH_NO_STORE_HEADERS,
  withVerifiedOAuthAccount,
  type VerifiedPrivyAccount,
} from './_oauth-privy.js'
import { claimPaymentTxLogForPurpose, isPaymentLedgerReady } from './_payment-ledger.js'
import { assertPaymentPayerMatchesSigner } from './_pixels-payment-payer.js'
import { checkPixelsRateLimits } from './_rate-limit.js'
import { getDirectorTreasury, verifyDirectorPayment } from './director-billing.js'

const QUOTE_TIER = 'mcp-compute'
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
      proof: z.object({
        signature: z.string().max(256),
        minCrtvaiWei: z.string().regex(/^[1-9][0-9]{0,77}$/),
        expiresAtMs: z.number().int().positive(),
        slippageBps: z.number().int().nonnegative(),
      }),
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

function checkoutResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: OAUTH_NO_STORE_HEADERS })
}

type CheckoutInput = z.infer<typeof checkoutRequest>
type ComputeQuote = z.infer<typeof computeQuote>
type Payment = NonNullable<CheckoutInput['payment']>
type CheckoutContext = Parameters<Parameters<typeof withVerifiedOAuthAccount>[1]>[0]

function quoteIsFunded(quote: ComputeQuote): boolean {
  return quote.consumed || quote.availableUsdc6 >= quote.quotedUsdc6
}

function fundedResponse(quote: ComputeQuote): Response {
  return checkoutResponse({ status: 'funded', tool: quote.tool, expiresAtMs: quote.expiresAtMs })
}

async function quotePayment(
  quote: ComputeQuote,
  paymentWallet: CheckoutInput['wallet'],
  account: VerifiedPrivyAccount,
): Promise<Response> {
  if (quoteIsFunded(quote)) return fundedResponse(quote)
  if (!paymentWallet || !ownsPaymentWallet(account.walletAddresses, paymentWallet)) {
    return checkoutResponse({ error: 'wallet_mismatch' }, 403)
  }
  if (quote.expiresAtMs <= Date.now()) return checkoutResponse({ error: 'quote_expired' }, 409)
  const treasury = getDirectorTreasury()
  if (!treasury) return checkoutResponse({ error: 'checkout_unavailable' }, 503)
  const { signature, minCrtvaiWei, expiresAtMs, slippageBps } = await quoteCrtvaiForUsdc6(
    quote.quotedUsdc6,
    { tier: QUOTE_TIER, quoteId: quote.quoteId },
  )
  return checkoutResponse({
    status: 'payment_required',
    tool: quote.tool,
    quotedUsdc6: quote.quotedUsdc6,
    treasury,
    expiresAtMs: Math.min(quote.expiresAtMs, expiresAtMs),
    proof: { signature, minCrtvaiWei: minCrtvaiWei.toString(), expiresAtMs, slippageBps },
  })
}

function ownsPaymentWallet(
  walletAddresses: readonly string[],
  paymentWallet: z.infer<typeof wallet>,
): boolean {
  return (
    walletAddresses.some(
      (address) => address.toLowerCase() === paymentWallet.signer.toLowerCase(),
    ) && assertPaymentPayerMatchesSigner(paymentWallet.payer, paymentWallet.signer).ok
  )
}

function validPaymentQuote(proof: Payment['proof'], quote: ComputeQuote): boolean {
  if (Date.now() - quote.createdAtMs >= REDEMPTION_WINDOW_MS) return false
  if (proof.signature.startsWith('unsigned:')) return false
  return verifyQuoteSignature({
    ...proof,
    minCrtvaiWei: BigInt(proof.minCrtvaiWei),
    quoteId: quote.quoteId,
    estimatedUsdc6: quote.quotedUsdc6,
    tier: QUOTE_TIER,
  })
}

function paymentMinedWithinQuote(
  proof: Payment['proof'],
  quote: ComputeQuote,
  minedAtMs?: number,
): boolean {
  const issuedAtMs = Math.max(
    quote.createdAtMs,
    proof.expiresAtMs - METOKEN_QUOTE_EXPIRY_SECONDS * 1000,
  )
  const deadlineMs = proof.expiresAtMs + METOKEN_QUOTE_SETTLEMENT_GRACE_SECONDS * 1000
  return minedAtMs !== undefined && minedAtMs >= issuedAtMs - 2000 && minedAtMs <= deadlineMs
}

async function verifyAndClaim(
  payment: Payment,
  quote: ComputeQuote,
  account: VerifiedPrivyAccount,
): Promise<string | Response> {
  if (!ownsPaymentWallet(account.walletAddresses, payment)) {
    return checkoutResponse({ error: 'wallet_mismatch' }, 403)
  }
  if (!validPaymentQuote(payment.proof, quote)) {
    return checkoutResponse({ error: 'invalid_payment_quote' }, 400)
  }

  const txHash = payment.txHash.toLowerCase()
  const receipt = await verifyDirectorPayment({
    txHash,
    from: payment.payer,
    verifiedSignerAddress: payment.signer,
    minAmountWei: BigInt(payment.proof.minCrtvaiWei),
    includeMinedAt: true,
  })
  if (!receipt.ok) {
    return checkoutResponse({ error: 'payment_not_verified', reason: receipt.reason }, 402)
  }

  if (!paymentMinedWithinQuote(payment.proof, quote, receipt.blockTimestampMs)) {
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

async function handleCheckoutQuote(
  input: CheckoutInput,
  { account, serverConfig }: CheckoutContext,
): Promise<Response> {
  const path = `/oauth/internal/checkout/${input.quoteId}`
  const body = { privyUserId: account.privyUserId }
  const upstream = (payload: typeof body & { paymentId?: string }) =>
    forwardOAuthServerRequest(serverConfig, path, { method: 'POST', body: payload })
  const result = await upstream(body)
  if (!result.ok) return result

  const quote = computeQuote.parse(await result.json())
  if (quote.quoteId !== input.quoteId)
    return checkoutResponse({ error: 'checkout_unavailable' }, 503)
  if (!input.payment) return quotePayment(quote, input.wallet, account)

  const paymentId = await verifyAndClaim(input.payment, quote, account)
  if (typeof paymentId !== 'string') return paymentId
  const funded = await upstream({ ...body, paymentId })
  return funded.ok ? fundedResponse(quote) : funded
}

async function handleVerifiedCheckout(
  request: Request,
  context: CheckoutContext,
): Promise<Response> {
  const parsed = checkoutRequest.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return checkoutResponse({ error: 'invalid_checkout_request' }, 400)

  const limited = await checkPixelsRateLimits(request, 'quote', {
    identity: context.account.privyUserId,
  })
  if (limited) return limited
  if (!isQuoteSigningConfigured() || !isPaymentLedgerReady()) {
    return checkoutResponse({ error: 'checkout_unavailable' }, 503)
  }
  return handleCheckoutQuote(parsed.data, context)
}

export async function POST(request: Request): Promise<Response> {
  const startedAt = performance.now()
  let outcome = 'unavailable'
  try {
    const response = await withVerifiedOAuthAccount(request, (context) =>
      handleVerifiedCheckout(request, context),
    )
    outcome = response.ok ? 'success' : response.status < 500 ? 'rejected' : 'unavailable'
    return response
  } catch {
    return checkoutResponse({ error: 'checkout_unavailable' }, 503)
  } finally {
    metric('mcp_checkout.requests', 1, { outcome })
    metric('mcp_checkout.duration_ms', performance.now() - startedAt, { outcome })
  }
}
