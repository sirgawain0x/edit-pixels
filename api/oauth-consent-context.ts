/// <reference types="node" />
/**
 * GET /api/oauth-consent-context?tx=<txId>
 * Verifies the user's Privy session and fetches safe display metadata for a pending
 * OAuth authorization transaction from the shared authorization service.
 */

import {
  forwardOAuthServerRequest,
  OAUTH_NO_STORE_HEADERS,
  withVerifiedOAuthAccount,
} from './_oauth-privy.js'

export async function GET(request: Request): Promise<Response> {
  return withVerifiedOAuthAccount(request, async ({ serverConfig }) => {
    const txId = new URL(request.url).searchParams.get('tx')?.trim() || ''
    if (!txId || txId.length > 128) {
      return Response.json(
        { error: 'Missing or invalid authorization transaction id' },
        { status: 400, headers: OAUTH_NO_STORE_HEADERS },
      )
    }

    return forwardOAuthServerRequest(
      serverConfig,
      `/oauth/internal/transactions/${encodeURIComponent(txId)}`,
      { method: 'GET' },
    )
  })
}
