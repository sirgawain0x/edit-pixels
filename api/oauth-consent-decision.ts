/// <reference types="node" />
/**
 * POST /api/oauth-consent-decision
 * Verifies the user's Privy session, resolves their Privy user ID and linked wallets,
 * and completes the single-use server-side handoff with the shared authorization service.
 */

import {
  forwardOAuthServerRequest,
  OAUTH_NO_STORE_HEADERS,
  withVerifiedOAuthAccount,
} from './_oauth-privy.js'

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readDecision(value: unknown): 'approve' | 'deny' | null {
  if (value === 'approve') return 'approve'
  if (value === 'deny') return 'deny'
  return null
}

function readScopes(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === 'string')
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null
}

function parseDecisionBody(raw: unknown): {
  txId: string
  decision: 'approve' | 'deny'
  approvedScopes?: string[]
} | null {
  const body = asRecord(raw)
  if (!body) return null
  const txId = readTrimmedString(body.txId)
  const decision = readDecision(body.decision)
  if (!txId || !decision) return null
  return { txId, decision, approvedScopes: readScopes(body.approvedScopes) }
}

export async function POST(request: Request): Promise<Response> {
  return withVerifiedOAuthAccount(request, async ({ account, serverConfig }) => {
    const parsed = parseDecisionBody(await request.json().catch(() => null))
    if (!parsed) {
      return Response.json(
        { error: 'txId and decision ("approve" or "deny") are required' },
        { status: 400, headers: OAUTH_NO_STORE_HEADERS },
      )
    }

    return forwardOAuthServerRequest(serverConfig, '/oauth/internal/handoff', {
      method: 'POST',
      body: {
        txId: parsed.txId,
        decision: parsed.decision,
        privyUserId: account.privyUserId,
        walletAddresses: account.walletAddresses,
        approvedScopes: parsed.approvedScopes,
      },
    })
  })
}
