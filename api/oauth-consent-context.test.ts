import { beforeEach, describe, expect, it, vi } from 'vitest'

const oauthPrivy = vi.hoisted(() => ({
  forwardOAuthServerRequest: vi.fn(),
  withVerifiedOAuthAccount: vi.fn(),
}))

vi.mock('./_oauth-privy.js', () => ({
  OAUTH_NO_STORE_HEADERS: { 'Cache-Control': 'no-store' },
  forwardOAuthServerRequest: oauthPrivy.forwardOAuthServerRequest,
  withVerifiedOAuthAccount: oauthPrivy.withVerifiedOAuthAccount,
}))

import { GET } from './oauth-consent-context.js'

const { forwardOAuthServerRequest, withVerifiedOAuthAccount } = oauthPrivy

const INVALID_TX_VALUES = ['.', '..', '%2e%2e', 'tx/evil', '']

beforeEach(() => {
  vi.clearAllMocks()
  withVerifiedOAuthAccount.mockImplementation(
    async (_request: Request, handler: (ctx: unknown) => Promise<Response>) =>
      handler({ serverConfig: { baseUrl: 'https://auth.example', handoffSecret: 'secret' } }),
  )
})

describe('GET /api/oauth-consent-context', () => {
  it.each(INVALID_TX_VALUES.map((tx) => [tx === '' ? '(empty)' : tx, tx] as const))(
    'rejects invalid tx=%s without upstream fetch',
    async (_label, tx) => {
      const query = tx === '' ? '' : `?tx=${encodeURIComponent(tx)}`
      const res = await GET(new Request(`https://pixels.test/api/oauth-consent-context${query}`))
      expect(res.status).toBe(400)
      expect(forwardOAuthServerRequest).not.toHaveBeenCalled()
      expect(withVerifiedOAuthAccount).not.toHaveBeenCalled()
    },
  )
})