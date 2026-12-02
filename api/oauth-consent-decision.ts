/// <reference types="node" />
/**
 * POST /api/oauth-consent-decision
 * Verifies the user's Privy session, resolves their Privy user ID and linked wallets,
 * and completes the single-use server-side handoff with the shared authorization service.
 *
 * Approved scopes are derived only from the pending transaction (server state) and the
 * pixels:* allowlist — never from the request body.
 */

import {
  forwardOAuthServerRequest,
  OAUTH_NO_STORE_HEADERS,
  withVerifiedOAuthAccount,
  type OAuthAuthServerConfig,
} from './_oauth-privy.js'
import { oauthIdErrorResponse, parseOAuthId } from './_oauth-ids.js'
import {
  grantableScopesFromTransaction,
  readOAuthScopeStrings,
} from './_oauth-scopes.js'

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readDecision(value: unknown): 'approve' | 'deny' | null {
  if (value === 'approve') return 'approve'
  if (value === 'deny') return 'deny'
  return null
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null
}

function parseDecisionBody(
  raw: unknown,
): { txId: string; decision: 'approve' | 'deny' } | 'invalid_tx' | null {
  const body = asRecord(raw)
  if (!body) return null
  const txRaw = readTrimmedString(body.txId)
  const decision = readDecision(body.decision)
  const txId = parseOAuthId(txRaw)
  if (txRaw && !txId) return 'invalid_tx'
  if (!txId || !decision) return null
  return { txId, decision }
}

async function resolveTransactionScopes(
  serverConfig: OAuthAuthServerConfig,
  txId: string,
): Promise<{ ok: true; scopes: string[] } | { ok: false; response: Response }> {
  const txResponse = await forwardOAuthServerRequest(
    serverConfig,
    `/oauth/internal/transactions/${encodeURIComponent(txId)}`,
    { method: 'GET' },
  )
  if (!txResponse.ok) {
    return { ok: false, response: txResponse }
  }
  const payload = (await txResponse.json()) as { scopes?: unknown }
  return { ok: true, scopes: readOAuthScopeStrings(payload.scopes) }
}

export async function POST(request: Request): Promise<Response> {
  return withVerifiedOAuthAccount(request, async ({ account, serverConfig }) => {
    const parsed = parseDecisionBody(await request.json().catch(() => null))
    if (parsed === 'invalid_tx') {
      return oauthIdErrorResponse('authorization transaction id')
    }
    if (!parsed) {
      return Response.json(
        { error: 'txId and decision ("approve" or "deny") are required' },
        { status: 400, headers: OAUTH_NO_STORE_HEADERS },
      )
    }

    let approvedScopes: string[] | undefined
    if (parsed.decision === 'approve') {
      const transaction = await resolveTransactionScopes(serverConfig, parsed.txId)
      if (!transaction.ok) return transaction.response

      approvedScopes = grantableScopesFromTransaction(transaction.scopes)
      if (approvedScopes.length === 0) {
        return Response.json(
          { error: 'Authorization request has no grantable scopes' },
          { status: 400, headers: OAUTH_NO_STORE_HEADERS },
        )
      }
    }

    return forwardOAuthServerRequest(serverConfig, '/oauth/internal/handoff', {
      method: 'POST',
      body: {
        txId: parsed.txId,
        decision: parsed.decision,
        privyUserId: account.privyUserId,
        walletAddresses: account.walletAddresses,
        ...(approvedScopes !== undefined ? { approvedScopes } : {}),
      },
    })
  })
}