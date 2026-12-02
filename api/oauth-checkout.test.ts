import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

const services = vi.hoisted(() => ({
  forward: vi.fn(),
  verifyReceipt: vi.fn(),
  claim: vi.fn(),
  verifySignature: vi.fn(),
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
vi.mock('./_metoken-curve-quote.js', () => ({
  isQuoteSigningConfigured: () => true,
  verifyQuoteSignature: services.verifySignature,
  quoteCrtvaiForUsdc6: async () => ({
    minCrtvaiWei: 100n,
    signature: 'signed',
    slippageBps: 100,
    expiresAtMs: Date.now() + 75_000,
  }),
}))
vi.mock('./director-billing.js', () => ({
  getDirectorTreasury: () => `0x${'c'.repeat(40)}`,
  verifyDirectorPayment: services.verifyReceipt,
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
const signer = `0x${'a'.repeat(40)}`
const txHash = `0x${'b'.repeat(64)}`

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
    proof: {
      signature: 'signed',
      minCrtvaiWei: '100',
      expiresAtMs: Date.now() + 70_000,
      slippageBps: 100,
    },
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
  services.verifyReceipt.mockResolvedValue({ ok: true, logIndex: 3, blockTimestampMs: Date.now() })
  services.claim.mockResolvedValue({ ok: true })
  services.verifySignature.mockReturnValue(true)
})

describe('MCP CRTVAI checkout', () => {
  it('prices the owner’s MCP quote without applying a payment', async () => {
    const result = await checkout()
    expect(await result.json()).toMatchObject({
      status: 'payment_required',
      quotedUsdc6: 2_000_000,
      proof: { minCrtvaiWei: '100' },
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

  it('claims a verified transfer for this quote before applying it to MCP', async () => {
    expect((await checkout(payment())).status).toBe(200)
    expect(services.verifyReceipt).toHaveBeenCalledWith({
      txHash,
      from: signer,
      verifiedSignerAddress: signer,
      minAmountWei: 100n,
      includeMinedAt: true,
    })
    expect(services.claim).toHaveBeenCalledWith(txHash, 3, {
      wallet: 'did:privy:buyer',
      purpose: `mcp-compute:${quoteId}`,
    })
    expect(services.forward.mock.calls[1]?.[2].body).toEqual({
      privyUserId: 'did:privy:buyer',
      paymentId: `${txHash}:3`,
    })
  })

  it('rejects an older transfer before claiming or applying it', async () => {
    services.verifyReceipt.mockResolvedValue({
      ok: true,
      logIndex: 3,
      blockTimestampMs: Date.now() - 80_000,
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
