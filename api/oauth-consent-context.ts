/// <reference types="node" />
/**
 * GET /api/oauth-consent-context?tx=<txId>
 * Verifies the user's Privy session and fetches safe display metadata for a pending
 * OAuth authorization transaction from the shared authorization service.
 */

import { oauthIdErrorResponse, parseOAuthId } from './_oauth-ids.js'
import {
  forwardOAuthServerRequest,
  withVerifiedOAuthAccount,
} from './_oauth-privy.js'

export async function GET(request: Request): Promise<Response> {
  const txId = parseOAuthId(new URL(request.url).searchParams.get('tx'))
  if (!txId) {
    return oauthIdErrorResponse('authorization transaction id')
  }

  return withVerifiedOAuthAccount(request, async ({ serverConfig }) =>
    forwardOAuthServerRequest(
      serverConfig,
      `/oauth/internal/transactions/${encodeURIComponent(txId)}`,
      { method: 'GET' },
    ),
  )
}
