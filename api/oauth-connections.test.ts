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

import { DELETE } from './oauth-connections.js'

const { forwardOAuthServerRequest, withVerifiedOAuthAccount } = oauthPrivy

const INVALID_GRANT_VALUES = ['.', '..', '%2e%2e', 'grant/evil', '']

beforeEach(() => {
  vi.clearAllMocks()
  withVerifiedOAuthAccount.mockImplementation(
    async (_request: Request, handler: (ctx: unknown) => Promise<Response>) =>
      handler({
        account: { privyUserId: 'did:privy:test', walletAddresses: [] },
        serverConfig: { baseUrl: 'https://auth.example', handoffSecret: 'secret' },
      }),
  )
})

describe('DELETE /api/oauth-connections', () => {
  it.each(INVALID_GRANT_VALUES.map((grantId) => [grantId === '' ? '(empty)' : grantId, grantId] as const))(
    'rejects invalid grantId=%s without upstream fetch',
    async (_label, grantId) => {
      const query = grantId === '' ? '' : `?grantId=${encodeURIComponent(grantId)}`
      const res = await DELETE(new Request(`https://pixels.test/api/oauth-connections${query}`, { method: 'DELETE' }))
      expect(res.status).toBe(400)
      expect(forwardOAuthServerRequest).not.toHaveBeenCalled()
      expect(withVerifiedOAuthAccount).not.toHaveBeenCalled()
    },
  )
})