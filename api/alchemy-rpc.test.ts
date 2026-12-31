import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

const mocks = vi.hoisted(() => ({
  verifyPrivy: vi.fn(),
  rateLimit: vi.fn(),
}))

vi.mock('./_wallet-auth.js', () => ({
  getBearerToken: (req: Request) => {
    const h = req.headers.get('authorization')
    return h?.startsWith('Bearer ') ? h.slice(7).trim() : null
  },
  verifyPrivyAccessToken: mocks.verifyPrivy,
}))
vi.mock('./_rate-limit.js', () => ({
  checkPixelsRateLimits: mocks.rateLimit,
}))

import { predictPixelsSmartAccountForSigner } from './_pixels-smart-account.js'
import { POST } from './alchemy-rpc.js'

const SIGNER = '0x1111111111111111111111111111111111111111'
const SMART_ACCOUNT = predictPixelsSmartAccountForSigner(SIGNER)

const fetchSpy = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', fetchSpy)
  mocks.rateLimit.mockResolvedValue(null)
  mocks.verifyPrivy.mockResolvedValue({
    address: SIGNER,
    linkedWalletAddresses: [SIGNER],
  })
  vi.stubEnv('ALCHEMY_API_KEY', 'server-secret-key')
  vi.stubEnv('ALCHEMY_POLICY_ID', 'server-policy-id')
  vi.stubEnv('ALCHEMY_GAS_POLICY_TYPE', 'erc20')
  vi.stubEnv('ALCHEMY_GAS_MAX_USDC6', '1000000')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('POST /api/alchemy-rpc', () => {
  it('requires Privy authentication for target=wallet', async () => {
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_requestAccount',
          params: [],
        }),
      }),
    )
    expect(res.status).toBe(401)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('injects server-only paymaster policyId and erc20 capabilities on wallet_prepareCalls', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
        status: 200,
      }),
    )
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        headers: { Authorization: 'Bearer privy-jwt' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_prepareCalls',
          params: [
            {
              chainId: '0x2105',
              from: SMART_ACCOUNT,
              calls: [],
              capabilities: { paymasterService: { policyId: 'attacker-spoofed' } },
            },
          ],
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.g.alchemy.com/v2')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer server-secret-key')
    const forwarded = JSON.parse(String(init.body))
    expect(forwarded.params[0].capabilities.paymasterService).toEqual({
      policyId: 'server-policy-id',
      erc20: {
        tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        maxTokenAmount: '0xf4240',
        postOpSettings: { autoApprove: true },
      },
    })
  })

  it('injects server paymaster on wallet_requestQuote_v0 when from matches caller SMA', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { quote: {} } }), {
        status: 200,
      }),
    )
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        headers: { Authorization: 'Bearer privy-jwt' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_requestQuote_v0',
          params: [
            {
              from: SMART_ACCOUNT,
              fromToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
              toToken: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEee',
              chainId: '0x2105',
              capabilities: { paymasterService: { policyId: 'client-spoofed' } },
            },
          ],
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const forwarded = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
    expect(forwarded.params[0].capabilities.paymasterService).toEqual({
      policyId: 'server-policy-id',
      erc20: {
        tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        maxTokenAmount: '0xf4240',
        postOpSettings: { autoApprove: true },
      },
    })
  })

  it('rejects sponsored swap quote when wallet_requestQuote_v0 from does not match caller SMA', async () => {
    const otherSmartAccount = predictPixelsSmartAccountForSigner(
      '0x4444444444444444444444444444444444444444',
    )
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { quote: {} } }), {
        status: 200,
      }),
    )
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        headers: { Authorization: 'Bearer privy-jwt' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_requestQuote_v0',
          params: [
            {
              from: otherSmartAccount,
              fromToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
              toToken: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEee',
              chainId: '0x2105',
            },
          ],
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const forwarded = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
    expect(forwarded.params[0].capabilities?.paymasterService).toBeUndefined()
  })

  it('injects paymaster when from matches the embedded wallet SMA even if an external wallet is listed first', async () => {
    const externalSigner = '0x2222222222222222222222222222222222222222'
    const embeddedSigner = '0x3333333333333333333333333333333333333333'
    const embeddedSmartAccount = predictPixelsSmartAccountForSigner(embeddedSigner)

    mocks.verifyPrivy.mockResolvedValue({
      address: externalSigner,
      linkedWalletAddresses: [externalSigner, embeddedSigner],
    })

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
        status: 200,
      }),
    )
    await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        headers: { Authorization: 'Bearer privy-jwt' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_prepareCalls',
          params: [
            {
              chainId: '0x2105',
              from: embeddedSmartAccount,
              calls: [],
            },
          ],
        }),
      }),
    )
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    const forwarded = JSON.parse(String(init.body))
    expect(forwarded.params[0].capabilities.paymasterService?.policyId).toBe('server-policy-id')
  })

  it('does not inject paymaster when wallet_prepareCalls from is another user smart account', async () => {
    const otherSigner = '0x4444444444444444444444444444444444444444'
    const otherSmartAccount = predictPixelsSmartAccountForSigner(otherSigner)

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
        status: 200,
      }),
    )
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        headers: { Authorization: 'Bearer privy-jwt' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_prepareCalls',
          params: [
            {
              chainId: '0x2105',
              from: otherSmartAccount,
              calls: [],
            },
          ],
        }),
      }),
    )
    expect(res.status).toBe(200)
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    const forwarded = JSON.parse(String(init.body))
    expect(forwarded.params[0].capabilities?.paymasterService).toBeUndefined()
  })

  it('does not inject paymaster when wallet_prepareCalls from does not match any linked signer', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
        status: 200,
      }),
    )
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        headers: { Authorization: 'Bearer privy-jwt' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_prepareCalls',
          params: [
            {
              chainId: '0x2105',
              from: '0xdeaddeaddeaddeaddeaddeaddeaddeaddead0001',
              calls: [],
            },
          ],
        }),
      }),
    )
    expect(res.status).toBe(200)
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    const forwarded = JSON.parse(String(init.body))
    expect(forwarded.params[0].capabilities?.paymasterService).toBeUndefined()
  })

  it('does not inject paymaster when wallet_prepareCalls omits from', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
        status: 200,
      }),
    )
    await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        headers: { Authorization: 'Bearer privy-jwt' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_prepareCalls',
          params: [{ chainId: '0x2105', calls: [] }],
        }),
      }),
    )
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    const forwarded = JSON.parse(String(init.body))
    expect(forwarded.params[0].capabilities?.paymasterService).toBeUndefined()
  })

  it('does not inject paymaster when ALCHEMY_POLICY_ID is unset even if VITE_ALCHEMY_POLICY_ID is set', async () => {
    vi.stubEnv('ALCHEMY_POLICY_ID', '')
    vi.stubEnv('VITE_ALCHEMY_POLICY_ID', 'vite-only-policy')

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
        status: 200,
      }),
    )
    await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=wallet', {
        method: 'POST',
        headers: { Authorization: 'Bearer privy-jwt' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'wallet_prepareCalls',
          params: [{ chainId: '0x2105', from: SMART_ACCOUNT, calls: [] }],
        }),
      }),
    )
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    const forwarded = JSON.parse(String(init.body))
    expect(forwarded.params[0].capabilities?.paymasterService).toBeUndefined()
  })

  it('rejects disallowed methods on read targets', async () => {
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=base', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_sendRawTransaction',
          params: [],
        }),
      }),
    )
    expect(res.status).toBe(403)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('rejects invalid JSON-RPC payloads', async () => {
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=base', {
        method: 'POST',
        body: JSON.stringify({ id: null }),
      }),
    )
    expect(res.status).toBe(400)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('falls back to public Base RPC when Alchemy returns 401 on target=base', async () => {
    fetchSpy
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x2105' }), { status: 200 }),
      )
    const res = await POST(
      new Request('https://pixels.test/api/alchemy-rpc?target=base', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      }),
    )
    expect(res.status).toBe(200)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://base-mainnet.g.alchemy.com/v2/server-secret-key',
    )
    expect(fetchSpy.mock.calls[1]?.[0]).toBe('https://mainnet.base.org')
  })
})
