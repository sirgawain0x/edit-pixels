import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

const services = vi.hoisted(() => ({
  forward: vi.fn(),
  verifyUsdc: vi.fn(),
  claim: vi.fn(),
}))
vi.mock('./_oauth-privy.js', () => ({
  OAUTH_NO_STORE_HEADERS: { 'Cache-Control': 'no-store' },
  withVerifiedOAuthAccount: (_: Request, handler: (context: unknown) => Promise<Response>) =>
    handler({
      account: { privyUserId: 'did:privy:buyer', walletAddresses: [`0x${'a'.repeat(40)}`] },
      serverConfig: {},
    }),
  forwardOAuthServerRequest: services.forward,
}))
vi.mock('./_rate-limit.js', () => ({ checkPixelsRateLimits: async () => null }))
vi.mock('./director-billing.js', () => ({
  getDirectorTreasury: () => `0x${'c'.repeat(40)}`,
}))
vi.mock('./_pixels-usdc-payment.js', () => ({
  verifyBaseUsdcPayment: services.verifyUsdc,
}))
vi.mock('./_payment-ledger.js', () => ({
  isPaymentLedgerReady: () => true,
  claimPaymentTxLogForPurpose: services.claim,
}))
vi.mock('./_pixels-payment-payer.js', () => ({
  assertPaymentPayerMatchesSigner: () => ({ ok: true }),
}))

import { POST } from './oauth-checkout.js'

const quoteId = 'd'.repeat(64)
const signer = `0x${'a'.repeat(40)}` as const
const treasury = `0x${'c'.repeat(40)}` as const
const txHash = `0x${'b'.repeat(64)}` as const

function checkout(payment?: Record<string, unknown>) {
  return POST(
    new Request('https://pixels.example.test/api/oauth-checkout', {
      method: 'POST',
      body: JSON.stringify({ quoteId, payment, wallet: { signer, payer: signer } }),
    }),
  )
}

function payment() {
  return {
    txHash,
    signer,
    payer: signer,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  services.forward.mockImplementation(async (_, __, { body }) =>
    Response.json(
      body.paymentId
        ? { availableUsdc6: 2_000_000 }
        : {
            quoteId,
            tool: 'generate_video_clip',
            quotedUsdc6: 2_000_000,
            availableUsdc6: 0,
            createdAtMs: Date.now() - 10_000,
            expiresAtMs: Date.now() + 60_000,
            consumed: false,
          },
    ),
  )
  services.verifyUsdc.mockResolvedValue({
    ok: true,
    amountUsdc6: 2_000_000n,
    logIndex: 3,
    blockTimestampMs: Date.now(),
  })
  services.claim.mockResolvedValue({ ok: true })
})

describe('MCP USDC checkout', () => {
  it('prices the owner’s MCP quote in USDC without applying a payment', async () => {
    const result = await checkout()
    expect(await result.json()).toMatchObject({
      status: 'payment_required',
      asset: 'USDC',
      quotedUsdc6: 2_000_000,
      treasury,
    })
    expect(services.forward.mock.calls[0]?.[2].body).toEqual({ privyUserId: 'did:privy:buyer' })
    expect(services.claim).not.toHaveBeenCalled()
  })

  it('does not issue a payment price for an unlinked wallet', async () => {
    const result = await POST(
      new Request('https://pixels.example.test/api/oauth-checkout', {
        method: 'POST',
        body: JSON.stringify({
          quoteId,
          wallet: { signer: `0x${'e'.repeat(40)}`, payer: `0x${'e'.repeat(40)}` },
        }),
      }),
    )
    expect(result.status).toBe(403)
    expect(services.claim).not.toHaveBeenCalled()
  })

  it('claims a verified USDC transfer for this quote before applying it to MCP', async () => {
    expect((await checkout(payment())).status).toBe(200)
    expect(services.verifyUsdc).toHaveBeenCalledWith({
      txHash,
      payer: signer,
      verifiedSignerAddress: signer,
      treasuryAddress: treasury,
      minAmountUsdc6: 2_000_000n,
    })
    expect(services.claim).toHaveBeenCalledWith(txHash, 3, {
      wallet: 'did:privy:buyer',
      purpose: `mcp-compute-usdc:${quoteId}`,
    })
    expect(services.forward).toHaveBeenNthCalledWith(2, {}, `/oauth/internal/checkout/${quoteId}`, {
      method: 'POST',
      body: { privyUserId: 'did:privy:buyer', paymentId: `${txHash}:3` },
    })
  })

  it('rejects a transfer mined before the quote was created', async () => {
    services.verifyUsdc.mockResolvedValue({
      ok: true,
      amountUsdc6: 2_000_000n,
      logIndex: 3,
      blockTimestampMs: Date.now() - 60_000,
    })
    expect((await checkout(payment())).status).toBe(402)
    expect(services.claim).not.toHaveBeenCalled()
    expect(services.forward).toHaveBeenCalledTimes(1)
  })

  it('cannot apply a transfer already claimed by another Pixels feature', async () => {
    services.claim.mockResolvedValue({ ok: false, reason: 'Payment transaction already used' })
    expect((await checkout(payment())).status).toBe(409)
    expect(services.forward).toHaveBeenCalledTimes(1)
  })
})
