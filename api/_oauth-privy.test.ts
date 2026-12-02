import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@privy-io/server-auth', () => ({ PrivyClient: vi.fn() }))
vi.mock('./_wallet-auth.js', () => ({
  getBearerToken: vi.fn(),
  getPrivyAuth: vi.fn(),
}))

import { forwardOAuthServerRequest } from './_oauth-privy.js'

const serverConfig = { baseUrl: 'https://auth.example', handoffSecret: 'handoff-secret' }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('forwardOAuthServerRequest', () => {
  it('returns 502 JSON with no-store when upstream fetch fails with a network error', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('fetch failed'))

    const res = await forwardOAuthServerRequest(
      serverConfig,
      '/oauth/internal/transactions/tx-1',
      { method: 'GET' },
    )

    expect(res.status).toBe(502)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    await expect(res.json()).resolves.toEqual({ error: 'OAuth authorization service unavailable' })
  })

  it('returns 502 JSON with no-store when upstream fetch aborts (timeout signal)', async () => {
    vi.mocked(fetch).mockImplementationOnce((_url, init) => {
      expect(init?.signal).toBeDefined()
      expect(AbortSignal.timeout).toBeTypeOf('function')
      return Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'))
    })

    const res = await forwardOAuthServerRequest(serverConfig, '/oauth/internal/transactions/tx-1', {
      method: 'GET',
    })

    expect(res.status).toBe(502)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    await expect(res.json()).resolves.toEqual({ error: 'OAuth authorization service unavailable' })
  })
})