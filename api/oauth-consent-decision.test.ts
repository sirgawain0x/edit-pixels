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

import { POST } from './oauth-consent-decision.js'

const SERVER = { baseUrl: 'https://auth.example', handoffSecret: 'handoff-secret' }
const ACCOUNT = { privyUserId: 'did:privy:test', walletAddresses: ['0xabc'] }

function post(body: Record<string, unknown>): Request {
  return new Request('https://pixels.test/api/oauth-consent-decision', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer privy-token',
    },
    body: JSON.stringify(body),
  })
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

const { forwardOAuthServerRequest, withVerifiedOAuthAccount } = oauthPrivy

beforeEach(() => {
  vi.clearAllMocks()
  withVerifiedOAuthAccount.mockImplementation(
    async (_request: Request, handler: (ctx: { account: typeof ACCOUNT; serverConfig: typeof SERVER }) => Promise<Response>) =>
      handler({ account: ACCOUNT, serverConfig: SERVER }),
  )
})

const INVALID_TX_VALUES = ['.', '..', '%2e%2e', 'tx/evil', '']

describe('POST /api/oauth-consent-decision', () => {
  it.each(INVALID_TX_VALUES.map((txId) => [txId === '' ? '(empty)' : txId, txId] as const))(
    'rejects invalid txId=%s without upstream fetch',
    async (_label, txId) => {
      const res = await POST(post({ txId, decision: 'approve' }))
      expect(res.status).toBe(400)
      expect(forwardOAuthServerRequest).not.toHaveBeenCalled()
    },
  )

  it('does not grant unrequested known scopes from the request body', async () => {
    forwardOAuthServerRequest.mockImplementation(async (_config, path, init) => {
      if (path.startsWith('/oauth/internal/transactions/')) {
        return jsonResponse({ scopes: ['pixels:read'] })
      }
      return jsonResponse({ redirectUrl: 'https://app.example/cb' })
    })

    const res = await POST(
      post({
        txId: 'tx-1',
        decision: 'approve',
        approvedScopes: ['pixels:read', 'pixels:direct'],
      }),
    )
    expect(res.ok).toBe(true)

    const handoffCall = forwardOAuthServerRequest.mock.calls.find((call) => call[1] === '/oauth/internal/handoff')
    expect(handoffCall?.[2]?.body).toMatchObject({
      approvedScopes: ['pixels:read'],
    })
  })

  it('does not grant unknown scopes from the transaction', async () => {
    forwardOAuthServerRequest.mockImplementation(async (_config, path) => {
      if (path.startsWith('/oauth/internal/transactions/')) {
        return jsonResponse({ scopes: ['pixels:read', 'evil:write'] })
      }
      return jsonResponse({ redirectUrl: 'https://app.example/cb' })
    })

    const res = await POST(post({ txId: 'tx-2', decision: 'approve' }))
    expect(res.ok).toBe(true)

    const handoffCall = forwardOAuthServerRequest.mock.calls.find((call) => call[1] === '/oauth/internal/handoff')
    expect(handoffCall?.[2]?.body).toMatchObject({
      approvedScopes: ['pixels:read'],
    })
  })

  it('still approves when the transaction includes valid requested scopes', async () => {
    forwardOAuthServerRequest.mockImplementation(async (_config, path) => {
      if (path.startsWith('/oauth/internal/transactions/')) {
        return jsonResponse({ scopes: ['pixels:read', 'pixels:generate'] })
      }
      return jsonResponse({ redirectUrl: 'https://app.example/cb' })
    })

    const res = await POST(post({ txId: 'tx-3', decision: 'approve' }))
    expect(res.ok).toBe(true)

    const handoffCall = forwardOAuthServerRequest.mock.calls.find((call) => call[1] === '/oauth/internal/handoff')
    expect(handoffCall?.[2]?.body).toMatchObject({
      approvedScopes: ['pixels:read', 'pixels:generate'],
    })
  })

  it('rejects approve when no grantable scopes remain on the transaction', async () => {
    forwardOAuthServerRequest.mockResolvedValueOnce(jsonResponse({ scopes: ['evil:all'] }))

    const res = await POST(post({ txId: 'tx-4', decision: 'approve' }))
    expect(res.status).toBe(400)
    expect(forwardOAuthServerRequest).toHaveBeenCalledTimes(1)
  })
})