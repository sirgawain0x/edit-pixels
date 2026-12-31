import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  OAUTH_CONSENT_DEAD_TX,
  OAUTH_CONSENT_SESSION_RETRY,
  OAuthConsentPage,
} from './oauth-consent-page'

const wallet = vi.hoisted(() => ({
  configured: true,
  ready: true,
  authenticated: true,
  connect: vi.fn(),
  disconnect: vi.fn().mockResolvedValue(undefined),
  reauthenticate: vi.fn().mockResolvedValue(undefined),
  user: { id: 'did:privy:creator-1', email: { address: 'creator@example.com' } },
  getAccessToken: vi.fn(),
}))

vi.mock('@/context/wallet-context', () => ({ useWalletContext: () => wallet }))

const fetchMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockReset()
  wallet.configured = true
  wallet.ready = true
  wallet.authenticated = true
  wallet.user = { id: 'did:privy:creator-1', email: { address: 'creator@example.com' } }
  wallet.connect = vi.fn()
  wallet.disconnect = vi.fn().mockResolvedValue(undefined)
  wallet.reauthenticate = vi.fn().mockResolvedValue(undefined)
  wallet.getAccessToken.mockResolvedValue('privy-session-jwt')
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('OAuthConsentPage', () => {
  it('requires Privy sign-in before loading consent details', () => {
    wallet.authenticated = false
    render(<OAuthConsentPage txId="tx-123" />)
    expect(screen.getByRole('button', { name: 'Sign in to continue' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to continue' }))
    expect(wallet.connect).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('loads consent context, submits approval handoff, and redirects to callback URL without Privy token', async () => {
    const onNavigate = vi.fn()
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read', 'pixels:generate'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            grants: [
              {
                grantId: 'grant-1',
                clientId: 'client-claude',
                clientName: 'Claude',
                scopes: ['pixels:read'],
                createdAtMs: Date.now(),
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            grantId: 'grant-2',
            redirectUrl: 'https://chatgpt.com/connector_platform_oauth_redirect?code=abc&state=s1',
          }),
          { status: 200 },
        ),
      )

    render(<OAuthConsentPage txId="tx-123" onNavigate={onNavigate} />)

    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())
    expect(screen.getByText('chatgpt.com')).toBeTruthy()
    expect(screen.getAllByText('pixels:read').length).toBeGreaterThan(0)
    expect(screen.getByText('pixels:generate')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))

    await waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith(
        'https://chatgpt.com/connector_platform_oauth_redirect?code=abc&state=s1',
      ),
    )

    // Verify Privy token was sent only to our same-origin API, never in redirect URL
    expect(onNavigate.mock.calls[0]?.[0]).not.toContain('privy-session-jwt')
  })

  it('keeps consent actions available when only the grants list fails', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'upstream' }), { status: 503 }))

    render(<OAuthConsentPage txId="tx-123" />)

    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Approve access' })).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Deny' })).not.toBeDisabled()
    expect(
      screen.getByText(
        'Unable to load connected AI applications. Sign out and try again, or refresh the page.',
      ),
    ).toBeTruthy()
  })

  it('shows an error when the connected applications list fails to load', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'upstream' }), { status: 503 }))

    render(<OAuthConsentPage txId="" />)

    await waitFor(() =>
      expect(
        screen.getByText(
          'Unable to load connected AI applications. Sign out and try again, or refresh the page.',
        ),
      ).toBeTruthy(),
    )
    expect(screen.queryByText('No connected AI applications yet.')).toBeNull()
  })

  it('clears connected applications when the signed-in account changes', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            grants: [
              {
                grantId: 'grant-a',
                clientId: 'client-a',
                clientName: 'App A',
                scopes: ['pixels:read'],
                createdAtMs: Date.now(),
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            grants: [
              {
                grantId: 'grant-b',
                clientId: 'client-b',
                clientName: 'App B',
                scopes: ['pixels:generate'],
                createdAtMs: Date.now(),
              },
            ],
          }),
          { status: 200 },
        ),
      )

    const view = render(<OAuthConsentPage txId="" />)
    await waitFor(() => expect(screen.getByText('App A')).toBeTruthy())

    wallet.user = { ...wallet.user, id: 'did:privy:creator-2' }
    view.rerender(<OAuthConsentPage txId="" />)

    await waitFor(() => expect(screen.getByText('App B')).toBeTruthy())
    expect(screen.queryByText('App A')).toBeNull()
  })

  it('surfaces revoke errors when the DELETE request fails', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            grants: [
              {
                grantId: 'grant-claude',
                clientId: 'client-claude',
                clientName: 'Claude',
                scopes: ['pixels:read'],
                createdAtMs: Date.now(),
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'fail' }), { status: 500 }))

    render(<OAuthConsentPage txId="" />)
    await waitFor(() => expect(screen.getByText('Claude')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))

    await waitFor(() =>
      expect(screen.getByText('Unable to revoke application access.')).toBeTruthy(),
    )
    expect(screen.getByText('Claude')).toBeTruthy()
  })

  it('disables sign out while a decision request is in flight', async () => {
    let resolveDecision!: (value: Response) => void
    const decisionPromise = new Promise<Response>((resolve) => {
      resolveDecision = resolve
    })

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))
      .mockImplementationOnce((url: string) => {
        if (url === '/api/oauth-consent-decision') return decisionPromise
        return Promise.resolve(new Response('{}', { status: 404 }))
      })

    render(<OAuthConsentPage txId="tx-123" />)
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign out' })).toBeDisabled())

    resolveDecision(new Response(JSON.stringify({ redirectUrl: 'https://cb.example' }), { status: 200 }))
  })

  it('does not navigate when a new keyed instance remounts before the decision resolves', async () => {
    const onNavigate = vi.fn()
    let resolveDecision!: (value: Response) => void
    const decisionPromise = new Promise<Response>((resolve) => {
      resolveDecision = resolve
    })

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))
      .mockImplementationOnce((url: string) => {
        if (url === '/api/oauth-consent-decision') return decisionPromise
        return Promise.resolve(new Response('{}', { status: 404 }))
      })
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-456',
            clientId: 'client-claude',
            clientName: 'Claude',
            redirectHost: 'claude.ai',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))

    const view = render(
      <OAuthConsentPage key="tx-123:creator-1" txId="tx-123" onNavigate={onNavigate} />,
    )
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))

    view.rerender(
      <OAuthConsentPage key="tx-456:creator-1" txId="tx-456" onNavigate={onNavigate} />,
    )
    await waitFor(() => expect(screen.getByText('Connect Claude')).toBeTruthy())

    resolveDecision(
      new Response(JSON.stringify({ redirectUrl: 'https://cb.example/stale' }), { status: 200 }),
    )
    await waitFor(() => expect(onNavigate).not.toHaveBeenCalled())
  })

  it('does not navigate after the account changes during a pending decision', async () => {
    const onNavigate = vi.fn()
    let resolveDecision!: (value: Response) => void
    const decisionPromise = new Promise<Response>((resolve) => {
      resolveDecision = resolve
    })

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))
      .mockImplementationOnce((url: string) => {
        if (url === '/api/oauth-consent-decision') return decisionPromise
        return Promise.resolve(new Response('{}', { status: 404 }))
      })

    const view = render(<OAuthConsentPage txId="tx-123" onNavigate={onNavigate} />)
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))

    const callsBeforeAccountSwitch = fetchMock.mock.calls.length
    wallet.user = { ...wallet.user, id: 'did:privy:creator-2' }
    view.rerender(<OAuthConsentPage txId="tx-123" onNavigate={onNavigate} />)
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBeforeAccountSwitch))

    resolveDecision(
      new Response(JSON.stringify({ redirectUrl: 'https://cb.example/continue' }), { status: 200 }),
    )
    await waitFor(() => expect(onNavigate).not.toHaveBeenCalled())
  })

  it('enables approve and deny for a new tx after a completed decision on another tx', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ grantId: 'grant-2' }), { status: 200 }))

    const view = render(<OAuthConsentPage txId="tx-123" />)
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approving…' })).toBeDisabled())

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-456',
            clientId: 'client-claude',
            clientName: 'Claude',
            redirectHost: 'claude.ai',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))

    view.rerender(<OAuthConsentPage txId="tx-456" />)
    await waitFor(() => expect(screen.getByText('Connect Claude')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Approve access' })).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Deny' })).not.toBeDisabled()
  })

  it('re-enables sign out after a successful handoff without redirectUrl', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ grantId: 'grant-2' }), { status: 200 }))

    render(<OAuthConsentPage txId="tx-123" />)
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Approving…' })).toBeDisabled())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign out' })).not.toBeDisabled())

    fireEvent.click(screen.getByRole('button', { name: 'Approving…' }))
    expect(
      fetchMock.mock.calls.filter(
        (call) => typeof call[0] === 'string' && call[0].includes('/api/oauth-consent-decision'),
      ),
    ).toHaveLength(1)
  })

  it('disables decision buttons after a successful handoff without redirectUrl', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ grantId: 'grant-2' }), { status: 200 }))

    render(<OAuthConsentPage txId="tx-123" />)
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())

    const approve = screen.getByRole('button', { name: 'Approve access' })
    fireEvent.click(approve)

    await waitFor(() => expect(screen.getByRole('button', { name: 'Approving…' })).toBeDisabled())

    const decisionCalls = fetchMock.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].includes('/api/oauth-consent-decision'),
    )
    expect(decisionCalls).toHaveLength(1)

    const reapprove = screen.getByRole('button', { name: 'Approving…' })
    fireEvent.click(reapprove)
    expect(
      fetchMock.mock.calls.filter(
        (call) => typeof call[0] === 'string' && call[0].includes('/api/oauth-consent-decision'),
      ),
    ).toHaveLength(1)
  })

  it('shows sign-in-again when the access token is missing on first load and keeps the transaction id', async () => {
    const consentPayload = {
      txId: 'tx-null-token',
      clientId: 'client-chatgpt',
      clientName: 'ChatGPT',
      redirectHost: 'chatgpt.com',
      scopes: ['pixels:read'],
      resource: 'https://mcp.creativeplatform.xyz/mcp/account',
      expiresAtMs: Date.now() + 600_000,
    }

    wallet.getAccessToken.mockResolvedValue(null)
    wallet.reauthenticate.mockImplementation(async () => {
      wallet.user = { ...wallet.user, id: 'did:privy:creator-2' }
      wallet.getAccessToken.mockResolvedValue('privy-session-jwt')
    })

    const view = render(
      <OAuthConsentPage key={`${consentPayload.txId}:${wallet.user.id}`} txId={consentPayload.txId} />,
    )

    await waitFor(() => expect(screen.getByText(OAUTH_CONSENT_SESSION_RETRY)).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify(consentPayload), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))

    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    await waitFor(() => expect(wallet.reauthenticate).toHaveBeenCalledOnce())

    view.rerender(
      <OAuthConsentPage key={`${consentPayload.txId}:${wallet.user.id}`} txId={consentPayload.txId} />,
    )
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())

    const contextCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === 'string' && call[0].includes('/api/oauth-consent-context'),
    )
    expect(contextCall?.[0]).toContain('tx=tx-null-token')
  })

  it('shows sign-in-again for a 401 consent-context response and keeps the transaction id', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))

    render(<OAuthConsentPage txId="tx-keep-401" />)

    await waitFor(() => expect(screen.getByText(OAUTH_CONSENT_SESSION_RETRY)).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
    expect(screen.queryByText(OAUTH_CONSENT_DEAD_TX)).toBeNull()

    const contextCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === 'string' && call[0].includes('/api/oauth-consent-context'),
    )
    expect(contextCall?.[0]).toContain('tx=tx-keep-401')

    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    await waitFor(() => expect(wallet.reauthenticate).toHaveBeenCalledOnce())
    expect(wallet.connect).not.toHaveBeenCalled()
    expect(wallet.disconnect).not.toHaveBeenCalled()
  })

  it('re-authenticates after 401 and reloads consent context for the same tx under a new identity', async () => {
    const consentPayload = {
      txId: 'tx-keep-401',
      clientId: 'client-chatgpt',
      clientName: 'ChatGPT',
      redirectHost: 'chatgpt.com',
      scopes: ['pixels:read'],
      resource: 'https://mcp.creativeplatform.xyz/mcp/account',
      expiresAtMs: Date.now() + 600_000,
    }

    wallet.reauthenticate.mockImplementation(async () => {
      wallet.user = { ...wallet.user, id: 'did:privy:creator-2' }
    })

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))

    const view = render(
      <OAuthConsentPage key={`${consentPayload.txId}:${wallet.user.id}`} txId={consentPayload.txId} />,
    )
    await waitFor(() => expect(screen.getByText(OAUTH_CONSENT_SESSION_RETRY)).toBeTruthy())

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify(consentPayload), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))

    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    await waitFor(() => expect(wallet.reauthenticate).toHaveBeenCalledOnce())

    view.rerender(
      <OAuthConsentPage key={`${consentPayload.txId}:${wallet.user.id}`} txId={consentPayload.txId} />,
    )
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())

    const contextCalls = fetchMock.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].includes('/api/oauth-consent-context'),
    )
    expect(contextCalls).toHaveLength(2)
    expect(contextCalls.every((call) => String(call[0]).includes('tx-keep-401'))).toBe(true)
    expect(screen.queryByText(OAUTH_CONSENT_SESSION_RETRY)).toBeNull()
  })

  it('shows restart-from-AI-app for expired consent transactions (404 and 410)', async () => {
    for (const status of [404, 410] as const) {
      fetchMock.mockReset()
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'gone' }), { status }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))

      const { unmount } = render(<OAuthConsentPage txId={`tx-dead-${status}`} />)

      await waitFor(() => expect(screen.getByText(OAUTH_CONSENT_DEAD_TX)).toBeTruthy())
      expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
      unmount()
    }
  })

  it('shows sign-in-again when access token lookup fails on approve and keeps the transaction id', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-approve-reject',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))

    wallet.getAccessToken
      .mockResolvedValueOnce('privy-session-jwt')
      .mockRejectedValueOnce(new Error('token lookup failed'))

    render(<OAuthConsentPage txId="tx-approve-reject" />)
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))

    await waitFor(() => expect(screen.getByText(OAUTH_CONSENT_SESSION_RETRY)).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
    expect(screen.getByText('Connect ChatGPT')).toBeTruthy()
    expect(
      fetchMock.mock.calls.some(
        (call) => typeof call[0] === 'string' && call[0].includes('/api/oauth-consent-decision'),
      ),
    ).toBe(false)
    const contextCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === 'string' && call[0].includes('/api/oauth-consent-context'),
    )
    expect(contextCall?.[0]).toContain('tx=tx-approve-reject')
  })

  it('shows sign-in-again for a 401 consent-decision response while keeping the connection card', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))

    render(<OAuthConsentPage txId="tx-123" />)
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))

    await waitFor(() => expect(screen.getByText(OAUTH_CONSENT_SESSION_RETRY)).toBeTruthy())
    expect(screen.getByText('Connect ChatGPT')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
    expect(screen.queryByText(OAUTH_CONSENT_DEAD_TX)).toBeNull()
  })

  it('shows restart-from-AI-app when approving a dead transaction (404)', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            txId: 'tx-123',
            clientId: 'client-chatgpt',
            clientName: 'ChatGPT',
            redirectHost: 'chatgpt.com',
            scopes: ['pixels:read'],
            resource: 'https://mcp.creativeplatform.xyz/mcp/account',
            expiresAtMs: Date.now() + 600_000,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ grants: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'gone' }), { status: 404 }))

    render(<OAuthConsentPage txId="tx-123" />)
    await waitFor(() => expect(screen.getByText('Connect ChatGPT')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Approve access' }))

    await waitFor(() => expect(screen.getByText(OAUTH_CONSENT_DEAD_TX)).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
  })

  it('surfaces revoke errors when access token lookup fails and clears revoking state', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          grants: [
            {
              grantId: 'grant-claude',
              clientId: 'client-claude',
              clientName: 'Claude',
              scopes: ['pixels:read'],
              createdAtMs: Date.now(),
            },
          ],
        }),
        { status: 200 },
      ),
    )

    wallet.getAccessToken
      .mockResolvedValueOnce('privy-session-jwt')
      .mockRejectedValueOnce(new Error('token lookup failed'))

    render(<OAuthConsentPage txId="" />)
    await waitFor(() => expect(screen.getByText('Claude')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))

    await waitFor(() =>
      expect(
        screen.getByText('Your session has expired. Sign in again before revoking access.'),
      ).toBeTruthy(),
    )
    expect(screen.getByRole('button', { name: 'Revoke' })).not.toBeDisabled()
    expect(screen.getByText('Claude')).toBeTruthy()
  })

  it('allows revoking an individual connected AI application', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            grants: [
              {
                grantId: 'grant-claude',
                clientId: 'client-claude',
                clientName: 'Claude',
                scopes: ['pixels:read', 'pixels:generate'],
                createdAtMs: Date.now(),
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ revoked: true }), { status: 200 }))

    render(<OAuthConsentPage txId="" />)

    await waitFor(() => expect(screen.getByText('Claude')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))

    await waitFor(() => expect(screen.getByText('No connected AI applications yet.')).toBeTruthy())
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/oauth-connections',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/oauth-connections?grantId=grant-claude',
      expect.objectContaining({
        method: 'DELETE',
        headers: { Authorization: 'Bearer privy-session-jwt' },
        credentials: 'same-origin',
      }),
    )
  })
})
