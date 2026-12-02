import { createPublicClient } from 'viem'
import { base } from 'viem/chains'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { baseBillingTransport } from './_base-billing-transport.js'

afterEach(() => vi.unstubAllEnvs())

function mockRpc(alchemyStatus: number) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    const status = new URL(url).hostname === 'mainnet.base.org' ? 200 : alchemyStatus
    const body =
      status === 200 ? { result: '0x2105' } : { error: { code: -32600, message: 'Unauthorized' } }
    return Response.json({ jsonrpc: '2.0', id: 1, ...body }, { status })
  })
}

describe('Base billing transport', () => {
  it('continues a Base read when the configured Alchemy credential is rejected', async () => {
    vi.stubEnv('ALCHEMY_API_KEY', '')
    vi.stubEnv('VITE_ALCHEMY_API_KEY', 'browser-only-test-key')
    const fetchFn = mockRpc(401)
    const client = createPublicClient({ chain: base, transport: baseBillingTransport({ fetchFn }) })

    expect(await client.getChainId()).toBe(base.id)
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(fetchFn.mock.calls[1]?.[0]).toBe('https://mainnet.base.org/')
  })

  it('uses the configured server credential when Alchemy replies successfully', async () => {
    vi.stubEnv('ALCHEMY_API_KEY', 'server-test-key')
    vi.stubEnv('VITE_ALCHEMY_API_KEY', 'browser-only-test-key')
    const fetchFn = mockRpc(200)
    const client = createPublicClient({ chain: base, transport: baseBillingTransport({ fetchFn }) })

    expect(await client.getChainId()).toBe(base.id)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://base-mainnet.g.alchemy.com/v2/server-test-key')
  })
})
