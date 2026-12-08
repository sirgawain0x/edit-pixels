/// <reference types="node" />
/**
 * Server-side Alchemy JSON-RPC proxy.
 * Keeps `ALCHEMY_API_KEY` and `ALCHEMY_POLICY_ID` private on the server:
 * - `target=wallet`: Privy-authenticated Alchemy Smart Wallet API proxy with server-side
 *   paymaster policy injection on `wallet_prepareCalls`.
 * - `target=base` | `target=arbitrum`: allowlisted read-only chain RPC with public RPC fallback.
 */

import { getAddress, toHex } from 'viem'
import { arbitrum, base } from 'viem/chains'
import { predictPixelsSmartAccountForSigner } from './_pixels-smart-account.js'
import { checkPixelsRateLimits } from './_rate-limit.js'
import { USDC_ADDRESS_BY_CHAIN_ID } from './_usdc-by-chain-id.js'
import { getBearerToken, verifyPrivyAccessToken } from './_wallet-auth.js'

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }
const UPSTREAM_TIMEOUT_MS = 15_000
const DEFAULT_MAX_GAS_USDC6 = 1_000_000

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

function getServerPolicyConfig(): {
  policyId: string | null
  policyType: string
  maxUsdc6: number
} {
  const policyId =
    process.env.ALCHEMY_POLICY_ID?.trim() || process.env.VITE_ALCHEMY_POLICY_ID?.trim() || null
  const policyType = (
    process.env.ALCHEMY_GAS_POLICY_TYPE?.trim() ||
    process.env.VITE_ALCHEMY_GAS_POLICY_TYPE?.trim() ||
    'none'
  ).toLowerCase()
  const rawMax = Number(
    process.env.ALCHEMY_GAS_MAX_USDC6?.trim() ||
      process.env.VITE_ALCHEMY_GAS_MAX_USDC6?.trim() ||
      DEFAULT_MAX_GAS_USDC6,
  )
  const maxUsdc6 =
    Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : DEFAULT_MAX_GAS_USDC6
  return { policyId, policyType, maxUsdc6 }
}

function parseChainId(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw
  if (typeof raw === 'string' && /^0x[0-9a-f]+$/i.test(raw)) return Number.parseInt(raw, 16)
  return null
}

function buildServerPaymasterCapability(chainId: number | null): Record<string, unknown> | null {
  const { policyId, policyType, maxUsdc6 } = getServerPolicyConfig()
  if (!policyId) return null
  if (policyType === 'erc20' && chainId !== null) {
    const tokenAddress = USDC_ADDRESS_BY_CHAIN_ID[chainId]
    if (tokenAddress) {
      return {
        policyId,
        erc20: {
          tokenAddress,
          maxTokenAmount: toHex(BigInt(maxUsdc6)),
          postOpSettings: { autoApprove: true },
        },
      }
    }
  }
  return { policyId }
}

function parsePrepareCallsFrom(param: Record<string, unknown>): `0x${string}` | null {
  const raw = param.from
  if (typeof raw !== 'string' || !raw.startsWith('0x')) return null
  try {
    return getAddress(raw)
  } catch {
    return null
  }
}

function callerOwnsPrepareCallsFrom(
  param: Record<string, unknown>,
  verifiedSignerAddress: string,
): boolean {
  const from = parsePrepareCallsFrom(param)
  if (!from) return false
  const expected = predictPixelsSmartAccountForSigner(verifiedSignerAddress)
  return from.toLowerCase() === expected.toLowerCase()
}

/** Strip client paymaster capabilities; optionally inject the server policy when authorized. */
function applyServerPaymasterPolicy(
  payload: JsonRpcBody,
  verifiedSignerAddress?: string,
): JsonRpcBody {
  if (payload.method !== 'wallet_prepareCalls' || !Array.isArray(payload.params)) return payload
  const first = payload.params[0]
  if (!first || typeof first !== 'object') return payload

  const param = { ...(first as Record<string, unknown>) }
  const existingCaps =
    param.capabilities && typeof param.capabilities === 'object'
      ? { ...(param.capabilities as Record<string, unknown>) }
      : {}
  delete existingCaps.paymasterService

  const maySponsor =
    verifiedSignerAddress &&
    callerOwnsPrepareCallsFrom(param, verifiedSignerAddress)

  if (maySponsor) {
    const paymasterService = buildServerPaymasterCapability(parseChainId(param.chainId))
    if (paymasterService) {
      existingCaps.paymasterService = paymasterService
    }
  }

  if (Object.keys(existingCaps).length > 0) {
    param.capabilities = existingCaps
  } else {
    delete param.capabilities
  }
  return { ...payload, params: [param, ...payload.params.slice(1)] }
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

  const patched = applyServerPaymasterPolicy(body, verified.address)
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
