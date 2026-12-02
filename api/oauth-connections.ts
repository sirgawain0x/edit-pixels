/// <reference types="node" />
/**
 * GET /api/oauth-connections — List connected AI applications for the verified Privy user.
 * DELETE /api/oauth-connections?grantId=... — Revoke a specific application grant.
 */

import { oauthIdErrorResponse, parseOAuthId } from './_oauth-ids.js'
import { forwardOAuthServerRequest, withVerifiedOAuthAccount } from './_oauth-privy.js'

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
  const grantId = parseOAuthId(new URL(request.url).searchParams.get('grantId'))
  if (!grantId) {
    return oauthIdErrorResponse('grantId')
  }

  return withVerifiedOAuthAccount(request, async ({ account, serverConfig }) =>
    forwardOAuthServerRequest(
      serverConfig,
      `/oauth/internal/grants/${encodeURIComponent(grantId)}?privyUserId=${encodeURIComponent(account.privyUserId)}`,
      { method: 'DELETE' },
    ),
  )
}
