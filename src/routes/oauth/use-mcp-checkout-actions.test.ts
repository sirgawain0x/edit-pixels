import { describe, expect, it, vi } from 'vitest'
import type { Hex } from 'viem'
import { createCheckoutPendingStore } from '@/routes/oauth/checkout-payment'
import { mcpCheckoutConfirmPayment } from '@/routes/oauth/use-mcp-checkout-actions'
import type { McpCheckoutDeps } from '@/routes/oauth/use-mcp-checkout-types'

const WALLET = {
  signer: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  payer: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
}

const TX = `0x${'cd'.repeat(32)}` as Hex

function mockStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
  }
}

function mockDeps(requestCheckout = vi.fn()): McpCheckoutDeps {
  return {
    storageKey: 'pixels:mcp-checkout-usdc:test:test',
    parseBalance: () => null,
    requestCheckout,
    resolvePayablePrice: vi.fn(),
    buildTransferOp: vi.fn(),
    checkoutLock: async (operation) => operation(),
    errorText: (failure) => (failure instanceof Error ? failure.message : 'failed'),
  }
}

describe('mcpCheckoutConfirmPayment', () => {
  it('submits verify with a stored txHash without the smart wallet client', async () => {
    const requestCheckout = vi.fn().mockResolvedValue({
      status: 'funded',
      tool: 'generate_video_clip',
      expiresAtMs: 1,
    })
    const store = createCheckoutPendingStore(mockStorage(), mockDeps().storageKey)
    const setResult = vi.fn()

    await mcpCheckoutConfirmPayment(
      mockDeps(requestCheckout),
      { ...WALLET, txHash: TX },
      store,
      WALLET,
      null,
      setResult,
    )

    expect(requestCheckout).toHaveBeenCalledWith({
      payment: { ...WALLET, txHash: TX },
      wallet: WALLET,
    })
    expect(setResult).toHaveBeenCalled()
  })

  it('requires the smart wallet client when only a call id is stored', async () => {
    const requestCheckout = vi.fn()
    const store = createCheckoutPendingStore(mockStorage(), mockDeps().storageKey)

    await expect(
      mcpCheckoutConfirmPayment(
        mockDeps(requestCheckout),
        { ...WALLET, callId: 'batch-verify' },
        store,
        WALLET,
        null,
        vi.fn(),
      ),
    ).rejects.toThrow('Smart wallet not ready')

    expect(requestCheckout).not.toHaveBeenCalled()
  })
})