// fallow-ignore-file unused-export,complexity
/// <reference types="node" />
/**
 * Creative Director billing helpers for the Vercel `/api/director` proxy.
 * Quotes are USDC6; settlement is a CRTVAI transfer to the platform treasury.
 */

import { createPublicClient, type Hex } from 'viem'
import { base } from 'viem/chains'
import { entryPoint07Address } from 'viem/account-abstraction'
import { predictPixelsSmartAccountForSigner } from './_pixels-smart-account.js'
import { baseBillingTransport } from './_base-billing-transport.js'
import { isPremiumWallet } from './_premium-membership.js'
import { isPaymentLedgerReady, releasePaymentTxLog } from './_payment-ledger.js'
import { assertPaymentPayerMatchesSigner } from './_pixels-payment-payer.js'
import { verifyCrtvaiPaymentFromReceipt } from './_pixels-crtvai-payment.js'
import { consumePaymentTxLog } from './_payment-ledger.js'
import {
  isQuoteSigningConfigured,
  METOKEN_QUOTE_SLIPPAGE_BPS,
  MetokenQuoteError,
  quoteCrtvaiForUsdc6,
  validateSettlementAgainstQuote,
  verifyQuoteSignature,
} from './_metoken-curve-quote.js'

/** Mirrors `DIRECTOR_USDC6_PER_AUDIO_MINUTE_RETAIL` in src/config/billing.ts */
const DIRECTOR_USDC6_PER_AUDIO_MINUTE_RETAIL = 50_000
/** Mirrors `DIRECTOR_USDC6_PER_AUDIO_MINUTE_PREMIUM` in src/config/billing.ts */
const DIRECTOR_USDC6_PER_AUDIO_MINUTE_PREMIUM = 25_000

export interface DirectorBillingQuote {
  quoteId: string
  signature: string
  expiresAtMs: number
  slippageBps: number
  billableMinutes: number
  estimatedUsdc6: number
  /** Minimum CRTVAI wei at live curve for this USD list price. */
  minCrtvaiWei: bigint
  tier: 'retail' | 'premium'
}

function billableAudioMinutes(audioDurationSeconds: number): number {
  if (!Number.isFinite(audioDurationSeconds) || audioDurationSeconds <= 0) return 0
  return audioDurationSeconds / 60
}

export async function quoteDirectorRate(
  audioDurationSeconds: number,
  isPremium: boolean,
): Promise<DirectorBillingQuote | null> {
  const minutes = billableAudioMinutes(audioDurationSeconds)
  if (minutes <= 0) return null
  const rate = isPremium
    ? DIRECTOR_USDC6_PER_AUDIO_MINUTE_PREMIUM
    : DIRECTOR_USDC6_PER_AUDIO_MINUTE_RETAIL
  const estimatedUsdc6 = Math.round((audioDurationSeconds * rate) / 60)
  if (estimatedUsdc6 <= 0) return null

  try {
    const curveQuote = await quoteCrtvaiForUsdc6(estimatedUsdc6, {
      tier: isPremium ? 'premium' : 'retail',
    })
    return {
      quoteId: curveQuote.quoteId,
      signature: curveQuote.signature,
      expiresAtMs: curveQuote.expiresAtMs,
      slippageBps: curveQuote.slippageBps,
      billableMinutes: minutes,
      estimatedUsdc6,
      minCrtvaiWei: curveQuote.minCrtvaiWei,
      tier: isPremium ? 'premium' : 'retail',
    }
  } catch (error) {
    if (error instanceof MetokenQuoteError) return null
    throw error
  }
}

/** Always retail — use when membership is unknown. */
export async function quoteDirectorRetail(
  audioDurationSeconds: number,
): Promise<DirectorBillingQuote | null> {
  return quoteDirectorRate(audioDurationSeconds, false)
}

/** Resolve quote using on-chain Unlock membership for `walletAddress`. */
export async function quoteDirectorForWallet(
  audioDurationSeconds: number,
  walletAddress: string | undefined,
): Promise<DirectorBillingQuote | null> {
  const premium = walletAddress ? await isPremiumWallet(walletAddress) : false
  return quoteDirectorRate(audioDurationSeconds, premium)
}

export async function resolveDirectorSettlementMinWei(
  quote: DirectorBillingQuote,
): Promise<bigint> {
  if (isDirectorBillingEnforced()) {
    if (!isQuoteSigningConfigured()) {
      throw new MetokenQuoteError(
        'quote_invalid',
        'Quote signing is not configured for enforced billing.',
      )
    }
    if (quote.signature.startsWith('unsigned:')) {
      throw new MetokenQuoteError('quote_invalid', 'Invalid quote signature')
    }
    if (quote.slippageBps !== METOKEN_QUOTE_SLIPPAGE_BPS) {
      throw new MetokenQuoteError('quote_invalid', 'Invalid quote slippage')
    }
  }
  if (
    !verifyQuoteSignature({
      quoteId: quote.quoteId,
      signature: quote.signature,
      estimatedUsdc6: quote.estimatedUsdc6,
      minCrtvaiWei: quote.minCrtvaiWei,
      expiresAtMs: quote.expiresAtMs,
      slippageBps: quote.slippageBps,
      tier: quote.tier,
    })
  ) {
    throw new MetokenQuoteError('quote_invalid', 'Invalid quote signature')
  }
  const { minAmountWei } = await validateSettlementAgainstQuote({
    estimatedUsdc6: quote.estimatedUsdc6,
    minCrtvaiWei: quote.minCrtvaiWei,
    expiresAtMs: quote.expiresAtMs,
    slippageBps: quote.slippageBps,
  })
  return minAmountWei
}

// fallow-ignore-next-line complexity
export function getDirectorTreasury(): `0x${string}` | null {
  const raw =
    process.env.PIXELS_TREASURY_ADDRESS?.trim() ||
    process.env.VITE_SUPERFLUID_RECEIVER?.trim() ||
    ''
  return raw.startsWith('0x') && raw.length >= 42 ? (raw as `0x${string}`) : null
}

/** Enforce CRTVAI payment on deployed Vercel when a treasury is configured. */
export function isDirectorBillingEnforced(): boolean {
  if (process.env.DIRECTOR_BILLING_SOFT === '1') return false
  return Boolean(process.env.VERCEL && getDirectorTreasury())
}

export type PaymentVerifyResult =
  | {
      ok: true
      amountWei: bigint
      logIndex: number
      inferredPayer?: string
      /** Block time of the transfer, when the caller asked for it (`includeMinedAt`). */
      blockTimestampMs?: number
    }
  | { ok: false; reason: string; httpStatus?: number }

/**
 * Confirm a CRTVAI Transfer log from `from` → treasury in `txHash`.
 */
// fallow-ignore-next-line complexity
export async function verifyDirectorPayment(options: {
  txHash: string
  from: string
  minAmountWei: bigint
  verifiedSignerAddress: string
  /**
   * Also report when the transfer was mined. Costs one extra block lookup, so it is opt-in:
   * only flows that settle against a time-bounded quote need it.
   */
  includeMinedAt?: boolean
  inferTranscriptionPayer?: boolean
}): Promise<PaymentVerifyResult> {
  const treasury = getDirectorTreasury()
  if (!treasury) return { ok: false, reason: 'Treasury not configured' }

  if (!options.txHash.startsWith('0x')) {
    return { ok: false, reason: 'Invalid payment transaction hash' }
  }

  const payer = options.from.trim()
  const signer = options.verifiedSignerAddress.trim()
  if (!payer.startsWith('0x') || payer.length < 42) {
    return { ok: false, reason: 'Invalid wallet address' }
  }

  const client = createPublicClient({
    chain: base,
    transport: baseBillingTransport(),
  })

  try {
    const receipt = await client.getTransactionReceipt({
      hash: options.txHash as Hex,
    })
    const tx = await client.getTransaction({ hash: options.txHash as Hex })

    // Older editor tabs omit the paying account. Only infer the signer's own smart
    // account for EntryPoint bundles, which also require a successful UserOperation.
    const inferredPayer =
      options.inferTranscriptionPayer &&
      payer.toLowerCase() === signer.toLowerCase() &&
      tx.from.toLowerCase() !== signer.toLowerCase() &&
      tx.to?.toLowerCase() === entryPoint07Address.toLowerCase()
        ? predictPixelsSmartAccountForSigner(signer)
        : undefined
    const verified = verifyCrtvaiPaymentFromReceipt({
      receipt,
      txFrom: tx.from,
      txTo: tx.to,
      verifiedSignerAddress: signer as `0x${string}`,
      payerAddress: inferredPayer ?? (payer as `0x${string}`),
      treasuryAddress: treasury,
      minAmountWei: options.minAmountWei,
    })
    if (!verified.ok) return verified
    if (inferredPayer && verified.transferFrom.toLowerCase() !== inferredPayer.toLowerCase()) {
      return { ok: false, reason: 'Payment sender does not match payer wallet' }
    }
    const payment = {
      ok: true as const,
      amountWei: verified.amountWei,
      logIndex: verified.logIndex,
      ...(inferredPayer ? { inferredPayer } : {}),
    }
    if (!options.includeMinedAt) return payment

    // The block time, not the request time: it is what decides whether a payment arrived inside
    // the window its quote was sold in.
    const block = await client.getBlock({ blockNumber: receipt.blockNumber })
    return { ...payment, blockTimestampMs: Number(block.timestamp) * 1000 }
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'Payment verification failed',
    }
  }
}

/**
 * Verify on-chain transfer then consume the tx hash (anti-replay).
 */
export async function verifyAndConsumeDirectorPayment(options: {
  txHash: string
  from: string
  minAmountWei: bigint
  purpose: string
  payerOmitted?: boolean
  verifiedSignerAddress: string
}): Promise<PaymentVerifyResult> {
  if (isDirectorBillingEnforced() && !isPaymentLedgerReady()) {
    return { ok: false, reason: 'Payment ledger unavailable (configure Upstash/Vercel KV)' }
  }

  const payerBinding = assertPaymentPayerMatchesSigner(options.from, options.verifiedSignerAddress)
  if (!payerBinding.ok) {
    return { ok: false, reason: payerBinding.reason, httpStatus: 403 }
  }

  const verified = await verifyDirectorPayment({
    txHash: options.txHash,
    from: options.from,
    minAmountWei: options.minAmountWei,
    verifiedSignerAddress: options.verifiedSignerAddress,
    inferTranscriptionPayer: options.purpose === 'transcribe' && options.payerOmitted === true,
  })
  if (!verified.ok) return verified

  const logIndex = verified.logIndex

  if (isDirectorBillingEnforced()) {
    try {
      const consumed = await consumePaymentTxLog(options.txHash, logIndex, {
        wallet: verified.inferredPayer ?? options.from,
        purpose: options.purpose,
      })
      if (!consumed.ok) return { ok: false, reason: consumed.reason }
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : 'Payment ledger failed',
      }
    }
  }

  return verified
}

/** Undo a consumed payment log after a pre-delivery Director failure. */
export async function releaseDirectorPayment(txHash: string, logIndex: number): Promise<void> {
  await releasePaymentTxLog(txHash, logIndex)
}
