/// <reference types="node" />
/**
 * Server-side Alchemy JSON-RPC proxy.
 * Keeps `ALCHEMY_API_KEY` and `ALCHEMY_POLICY_ID` private on the server:
 * - `target=wallet`: Privy-authenticated Alchemy Smart Wallet API proxy with server-side
 *   paymaster policy injection on {@link PAYMASTER_FROM_BOUND_METHODS} with
 *   `params[0].from` bound to the caller's linked signer smart accounts.
 * - `target=base` | `target=arbitrum`: allowlisted read-only chain RPC with public RPC fallback.
 */

import { arbitrum, base } from 'viem/chains'
import { applyServerPaymasterPolicy } from './alchemy-paymaster-policy.js'
import { checkPixelsRateLimits } from './_rate-limit.js'
import { getBearerToken, verifyPrivyAccessToken } from './_wallet-auth.js'

export { PAYMASTER_FROM_BOUND_METHODS } from './alchemy-paymaster-policy.js'

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }
const UPSTREAM_TIMEOUT_MS = 15_000
const WALLET_ALLOWED_METHODS = new Set([
  'wallet_requestAccount',
  'wallet_prepareCalls',
  'wallet_sendPreparedCalls',
  'wallet_getCallsStatus',
  'wallet_getCapabilities',
  'wallet_listAccounts',
  'wallet_requestQuote_v0',
  'wallet_getSwapQuote',
  'eth_chainId',
])

const READ_ALLOWED_METHODS = new Set([
  'eth_call',
  'eth_getBalance',
  'eth_blockNumber',
  'eth_chainId',
  'eth_getTransactionReceipt',
  'eth_getTransactionByHash',
  'eth_getBlockByNumber',
  'eth_getCode',
  'eth_gasPrice',
  'eth_maxPriorityFeePerGas',
  'eth_feeHistory',
  'eth_estimateGas',
  'eth_getLogs',
])

const CHAIN_CONFIG = {
  base: {
    alchemyHost: 'https://base-mainnet.g.alchemy.com/v2',
    publicRpc: 'https://mainnet.base.org',
    chainId: base.id,
  },
  arbitrum: {
    alchemyHost: 'https://arb-mainnet.g.alchemy.com/v2',
    publicRpc: 'https://arb1.arbitrum.io/rpc',
    chainId: arbitrum.id,
  },
} as const

type ProxyTarget = 'wallet' | 'base' | 'arbitrum'

interface JsonRpcBody {
  jsonrpc?: string
  id?: string | number | null
  method: string
  params?: unknown[]
}

function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: NO_STORE_HEADERS })
}

function getServerAlchemyKey(): string | null {
  const key = process.env.ALCHEMY_API_KEY?.trim() || process.env.VITE_ALCHEMY_API_KEY?.trim()
  return key || null
}

function parseTarget(request: Request): ProxyTarget | null {
  const target = new URL(request.url).searchParams.get('target')
  if (target === 'wallet' || target === 'base' || target === 'arbitrum') return target
  return null
}

function normalizeRpcId(raw: unknown): string | number | null {
  if (typeof raw === 'string' || typeof raw === 'number' || raw === null) return raw
  return 1
}

function parseRpcBody(raw: unknown): JsonRpcBody | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const method = typeof record.method === 'string' ? record.method.trim() : ''
  if (!method) return null
  return {
    jsonrpc: typeof record.jsonrpc === 'string' ? record.jsonrpc : '2.0',
    id: normalizeRpcId(record.id),
    method,
    params: Array.isArray(record.params) ? record.params : [],
  }
}

async function forwardJsonRpc(
  url: string,
  body: JsonRpcBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  })
}

async function proxyUpstreamResponse(upstream: Response): Promise<Response> {
  const text = await upstream.text()
  return new Response(text, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
      ...NO_STORE_HEADERS,
    },
  })
}

function buildWalletUpstreamHeaders(request: Request, apiKey: string): Record<string, string> {
  const sdkVersion = request.headers.get('alchemy-aa-sdk-version')?.trim()
  return sdkVersion
    ? { Authorization: `Bearer ${apiKey}`, 'Alchemy-AA-Sdk-Version': sdkVersion }
    : { Authorization: `Bearer ${apiKey}` }
}

async function handleWalletProxy(request: Request, body: JsonRpcBody): Promise<Response> {
  if (!WALLET_ALLOWED_METHODS.has(body.method)) return jsonError('Method not allowed', 403)
  const token = getBearerToken(request)
  if (!token) return jsonError('Missing Authorization Bearer token', 401)

  const verified = await verifyPrivyAccessToken(token)
  if (!verified) return jsonError('Invalid or expired Privy session token', 401)

  const limited = await checkPixelsRateLimits(request, 'quote', { identity: verified.address })
  if (limited) return limited

  const apiKey = getServerAlchemyKey()
  if (!apiKey) return jsonError('Alchemy RPC is not configured', 503)

  const patched = applyServerPaymasterPolicy(body, verified.linkedWalletAddresses)
  const upstream = await forwardJsonRpc(
    'https://api.g.alchemy.com/v2',
    patched,
    buildWalletUpstreamHeaders(request, apiKey),
  )
  return proxyUpstreamResponse(upstream)
}

async function handleReadProxy(
  request: Request,
  target: 'base' | 'arbitrum',
  body: JsonRpcBody,
): Promise<Response> {
  if (!READ_ALLOWED_METHODS.has(body.method)) return jsonError('Method not allowed', 403)
  const limited = await checkPixelsRateLimits(request, 'quote')
  if (limited) return limited

  const cfg = CHAIN_CONFIG[target]
  const apiKey = getServerAlchemyKey()
  if (apiKey) {
    try {
      const primary = await forwardJsonRpc(`${cfg.alchemyHost}/${apiKey}`, body)
      if (primary.ok) return proxyUpstreamResponse(primary)
    } catch {
      // Fall through to public RPC fallback below.
    }
  }
  const fallbackRes = await forwardJsonRpc(cfg.publicRpc, body)
  return proxyUpstreamResponse(fallbackRes)
}

export async function POST(request: Request): Promise<Response> {
  const target = parseTarget(request)
  if (!target) return jsonError('Invalid RPC target', 400)

  const body = parseRpcBody(await request.json().catch(() => null))
  if (!body) return jsonError('Invalid JSON-RPC payload', 400)

  try {
    return target === 'wallet'
      ? await handleWalletProxy(request, body)
      : await handleReadProxy(request, target, body)
  } catch {
    return jsonError('RPC upstream unavailable', 502)
  }
}
