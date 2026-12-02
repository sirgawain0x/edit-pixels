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

async function quotePayment(quote: ComputeQuote): Promise<Response> {
  if (quote.consumed || quote.availableUsdc6 >= quote.quotedUsdc6) {
    return checkoutResponse({ status: 'funded', tool: quote.tool, expiresAtMs: quote.expiresAtMs })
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

async function verifyAndClaim(
  payment: NonNullable<CheckoutInput['payment']>,
  quote: ComputeQuote,
  account: { privyUserId: string; walletAddresses: readonly string[] },
): Promise<string | Response> {
  if (!ownsPaymentWallet(account.walletAddresses, payment)) {
    return checkoutResponse({ error: 'wallet_mismatch' }, 403)
  }

  const minAmountWei = BigInt(payment.proof.minCrtvaiWei)
  if (
    Date.now() - quote.createdAtMs >= REDEMPTION_WINDOW_MS ||
    payment.proof.signature.startsWith('unsigned:') ||
    !verifyQuoteSignature({
      ...payment.proof,
      minCrtvaiWei: minAmountWei,
      quoteId: quote.quoteId,
      estimatedUsdc6: quote.quotedUsdc6,
      tier: QUOTE_TIER,
    })
  ) {
    return checkoutResponse({ error: 'invalid_payment_quote' }, 400)
  }

  const txHash = payment.txHash.toLowerCase()
  const receipt = await verifyDirectorPayment({
    txHash,
    from: payment.payer,
    verifiedSignerAddress: payment.signer,
    minAmountWei,
    includeMinedAt: true,
  })
  if (!receipt.ok) {
    return checkoutResponse({ error: 'payment_not_verified', reason: receipt.reason }, 402)
  }

  const issuedAtMs = Math.max(
    quote.createdAtMs,
    payment.proof.expiresAtMs - METOKEN_QUOTE_EXPIRY_SECONDS * 1000,
  )
  const deadlineMs = payment.proof.expiresAtMs + METOKEN_QUOTE_SETTLEMENT_GRACE_SECONDS * 1000
  if (
    receipt.blockTimestampMs === undefined ||
    receipt.blockTimestampMs < issuedAtMs - 2000 ||
    receipt.blockTimestampMs > deadlineMs
  ) {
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

      const { quoteId, payment } = parsed.data
      const path = `/oauth/internal/checkout/${quoteId}`
      const body = { privyUserId: account.privyUserId }
      const result = await forwardOAuthServerRequest(serverConfig, path, { method: 'POST', body })
      if (!result.ok) return result
      const quote = computeQuote.parse(await result.json())
      if (quote.quoteId !== quoteId || !isQuoteSigningConfigured() || !isPaymentLedgerReady()) {
        return checkoutResponse({ error: 'checkout_unavailable' }, 503)
      }
      if (!payment) {
        const paymentWallet = parsed.data.wallet
        const needsPayment = !quote.consumed && quote.availableUsdc6 < quote.quotedUsdc6
        if (
          needsPayment &&
          (!paymentWallet || !ownsPaymentWallet(account.walletAddresses, paymentWallet))
        ) {
          return checkoutResponse({ error: 'wallet_mismatch' }, 403)
        }
        return await quotePayment(quote)
      }

      const paymentId = await verifyAndClaim(payment, quote, account)
      if (typeof paymentId !== 'string') return paymentId
      const funded = await forwardOAuthServerRequest(serverConfig, path, {
        method: 'POST',
        body: { ...body, paymentId },
      })
      if (!funded.ok) return funded
      return checkoutResponse({
        status: 'funded',
        tool: quote.tool,
        expiresAtMs: quote.expiresAtMs,
      })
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
