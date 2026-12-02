/// <reference types="node" />
/**
 * Server-side Privy authentication and shared proxy helper for Creative Pixels OAuth routes.
 * Resolves the verified Privy user ID (`did:privy:...`) as account identity and
 * linked wallet addresses as verified account attributes.
 */

import { PrivyClient } from '@privy-io/server-auth'
import { getBearerToken, getPrivyAuth } from './_wallet-auth.js'

export interface VerifiedPrivyAccount {
  privyUserId: string
  walletAddresses: string[]
}

export interface OAuthAuthServerConfig {
  baseUrl: string
  handoffSecret: string
}

export const OAUTH_NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
}

let privyClient: PrivyClient | null = null

function getPrivyClient(): PrivyClient | null {
  if (privyClient) return privyClient
  const auth = getPrivyAuth()
  if (!auth) return null
  privyClient = new PrivyClient(auth.appId, auth.appSecret)
  return privyClient
}

function asHexAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return value.startsWith('0x') ? value.toLowerCase() : null
}

function extractWalletAddress(account: unknown): string | null {
  if (!account || typeof account !== 'object') return null
  const record = account as { type?: unknown; address?: unknown }
  return record.type === 'wallet' ? asHexAddress(record.address) : null
}

function getOAuthAuthServerConfig(): OAuthAuthServerConfig | null {
  const baseUrl = (process.env.OAUTH_AUTH_SERVER_URL || process.env.OAUTH_ISSUER_URL)?.trim()
  const handoffSecret = process.env.OAUTH_HANDOFF_SECRET?.trim()
  if (!baseUrl || !handoffSecret) return null
  return { baseUrl: baseUrl.replace(/\/$/, ''), handoffSecret }
}

async function listUserWallets(client: PrivyClient, userId: string): Promise<string[]> {
  const user = await client.getUserById(userId)
  const linked = user ? user.linkedAccounts : []
  const wallets = linked.map(extractWalletAddress).filter((addr): addr is string => addr !== null)
  return Array.from(new Set(wallets))
}

async function resolveVerifiedPrivyAccount(
  client: PrivyClient,
  token: string,
): Promise<VerifiedPrivyAccount | null> {
  try {
    const claims = await client.verifyAuthToken(token)
    if (!claims?.userId) return null
    const walletAddresses = await listUserWallets(client, claims.userId)
    return { privyUserId: claims.userId, walletAddresses }
  } catch {
    return null
  }
}

export async function forwardOAuthServerRequest(
  serverConfig: OAuthAuthServerConfig,
  path: string,
  init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown },
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${serverConfig.handoffSecret}`,
  }
  const hasBody = init.body !== undefined
  if (hasBody) headers['Content-Type'] = 'application/json'

  let upstream: Response
  try {
    upstream = await fetch(`${serverConfig.baseUrl}${path}`, {
      method: init.method,
      headers,
      body: hasBody ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    return Response.json(
      { error: 'OAuth authorization service unavailable' },
      { status: 502, headers: OAUTH_NO_STORE_HEADERS },
    )
  }
  const payload = await upstream.json().catch(() => ({ error: 'Upstream error' }))
  return Response.json(payload, { status: upstream.status, headers: OAUTH_NO_STORE_HEADERS })
}

function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: OAUTH_NO_STORE_HEADERS })
}

function getOAuthRuntime(): { client: PrivyClient; serverConfig: OAuthAuthServerConfig } | null {
  const client = getPrivyClient()
  const serverConfig = getOAuthAuthServerConfig()
  return client && serverConfig ? { client, serverConfig } : null
}

export async function withVerifiedOAuthAccount(
  request: Request,
  handler: (ctx: {
    account: VerifiedPrivyAccount
    serverConfig: OAuthAuthServerConfig
  }) => Promise<Response>,
): Promise<Response> {
  const token = getBearerToken(request)
  if (!token) return jsonError('Missing Authorization Bearer token', 401)

  const runtime = getOAuthRuntime()
  if (!runtime) return jsonError('OAuth authorization service is not configured', 503)

  const account = await resolveVerifiedPrivyAccount(runtime.client, token)
  if (!account) return jsonError('Invalid or expired Privy session token', 401)

  return handler({ account, serverConfig: runtime.serverConfig })
}
