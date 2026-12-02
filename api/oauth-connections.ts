/// <reference types="node" />
/**
 * GET /api/oauth-connections — List connected AI applications for the verified Privy user.
 * DELETE /api/oauth-connections?grantId=... — Revoke a specific application grant.
 */

import {
  forwardOAuthServerRequest,
  OAUTH_NO_STORE_HEADERS,
  withVerifiedOAuthAccount,
} from './_oauth-privy.js'

export async function GET(request: Request): Promise<Response> {
  return withVerifiedOAuthAccount(request, async ({ account, serverConfig }) =>
    forwardOAuthServerRequest(
      serverConfig,
      `/oauth/internal/grants?privyUserId=${encodeURIComponent(account.privyUserId)}`,
      { method: 'GET' },
    ),
  )
}

export async function DELETE(request: Request): Promise<Response> {
  return withVerifiedOAuthAccount(request, async ({ account, serverConfig }) => {
    const grantId = new URL(request.url).searchParams.get('grantId')?.trim() || ''
    if (!grantId) {
      return Response.json(
        { error: 'grantId query parameter is required' },
        { status: 400, headers: OAUTH_NO_STORE_HEADERS },
      )
    }

    return forwardOAuthServerRequest(
      serverConfig,
      `/oauth/internal/grants/${encodeURIComponent(grantId)}?privyUserId=${encodeURIComponent(account.privyUserId)}`,
      { method: 'DELETE' },
    )
  })
}
