/// <reference types="node" />
/**
 * Syncs the shared `.creativeplatform.xyz` `crtv_ad_free` cookie against
 * Creative TV's sovereign Unlock Protocol passes on Base Mainnet.
 * Kept self-contained inside `api/` (zero `src/` imports).
 */

import { PrivyClient } from '@privy-io/server-auth'
import { getBearerToken, getPrivyAuth } from './_wallet-auth.js'

const AD_FREE_COOKIE_NAME = 'crtv_ad_free'
const AD_FREE_COOKIE_MAX_AGE = 3600
const GET_HAS_VALID_KEY_SELECTOR = '0x6d8ea5b4'
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const BOOL_WORD_RE = /^0x[0-9a-fA-F]{64}$/
const WALLET_ACCOUNT_TYPES = new Set(['wallet', 'smart_wallet'])
const NO_STORE = { 'Cache-Control': 'no-store' }

const DEFAULT_SOVEREIGN_LOCKS = [
  { tier: 'brand', address: '0x0CDb3E2F98a5347614d3590F9aF5A6411FdDd647' },
  { tier: 'pro', address: '0x0D2993747cAca6456129551d798499B643348020' },
  { tier: 'creator', address: '0xab0401164288e1F00a795cfCC5AbE51c35235686' },
] as const

const COMPROMISED_LEGACY_LOCKS = new Set([
  '0xf7c4cd399395d80f9d61fde833849106775269c6',
  '0x13b818daf7016b302383737ba60c3a39fef231cf',
  '0x9c3744c96200a52d05a630d4aec0db707d7509be',
])

let cachedPrivyClient: PrivyClient | null = null

function getPrivyClient(): PrivyClient | null {
  if (cachedPrivyClient) return cachedPrivyClient
  const auth = getPrivyAuth()
  if (!auth) return null
  cachedPrivyClient = new PrivyClient(auth.appId, auth.appSecret)
  return cachedPrivyClient
}

function normalizeEvmAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return EVM_ADDRESS_RE.test(trimmed) ? trimmed.toLowerCase() : null
}

function resolveLock(raw: string | undefined, fallback: string): string {
  const normalized = normalizeEvmAddress(raw)
  if (!normalized) return fallback
  return COMPROMISED_LEGACY_LOCKS.has(normalized) ? fallback : normalized
}

function getSovereignLocks() {
  const env = process.env
  return [
    {
      tier: 'brand',
      address: resolveLock(
        env.BASE_BRAND_LOCK_ADDRESS || env.NEXT_PUBLIC_BASE_BRAND_LOCK_ADDRESS,
        DEFAULT_SOVEREIGN_LOCKS[0].address,
      ),
    },
    {
      tier: 'pro',
      address: resolveLock(
        env.BASE_PRO_LOCK_ADDRESS || env.NEXT_PUBLIC_BASE_PRO_LOCK_ADDRESS,
        DEFAULT_SOVEREIGN_LOCKS[1].address,
      ),
    },
    {
      tier: 'creator',
      address: resolveLock(
        env.BASE_CREATOR_LOCK_ADDRESS || env.NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS,
        DEFAULT_SOVEREIGN_LOCKS[2].address,
      ),
    },
  ]
}

function resolveBaseRpcUrl(): string {
  const alchemyKey = process.env.ALCHEMY_API_KEY?.trim()
  if (alchemyKey) return `https://base-mainnet.g.alchemy.com/v2/${alchemyKey}`
  return (
    process.env.BASE_RPC_URL?.trim() ||
    process.env.NEXT_PUBLIC_BASE_RPC_URL?.trim() ||
    'https://mainnet.base.org'
  )
}

function isNonZeroWord(value: unknown): boolean {
  return typeof value === 'string' && BOOL_WORD_RE.test(value) && BigInt(value) !== 0n
}

async function checkHasValidKey(
  rpcUrl: string,
  lockAddress: string,
  walletAddress: string,
): Promise<boolean> {
  const padded = walletAddress.toLowerCase().slice(2).padStart(64, '0')
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to: lockAddress, data: `${GET_HAS_VALID_KEY_SELECTOR}${padded}` }, 'latest'],
    }),
    signal: AbortSignal.timeout(5_000),
  })
  if (!res.ok) return false
  const payload = (await res.json().catch(() => null)) as { result?: unknown } | null
  return isNonZeroWord(payload?.result)
}

async function hasActiveCreativePass(
  addresses: string[],
): Promise<{ adFree: boolean; tier: string | null }> {
  const unique = Array.from(new Set(addresses))
  if (unique.length === 0) return { adFree: false, tier: null }

  const rpcUrl = resolveBaseRpcUrl()
  for (const lock of getSovereignLocks()) {
    const checks = await Promise.all(
      unique.map((addr) => checkHasValidKey(rpcUrl, lock.address, addr).catch(() => false)),
    )
    if (checks.some(Boolean)) return { adFree: true, tier: lock.tier }
  }
  return { adFree: false, tier: null }
}

function firstHeaderValue(request: Request, name: string): string {
  return request.headers.get(name)?.split(',')[0]?.trim() ?? ''
}

function isCreativeDomainHost(request: Request): boolean {
  const hostHeader = firstHeaderValue(request, 'x-forwarded-host') || request.headers.get('host')
  const hostname = (hostHeader ?? '').split(':')[0].toLowerCase()
  return hostname === 'creativeplatform.xyz' || hostname.endsWith('.creativeplatform.xyz')
}

function isHttpsRequest(request: Request): boolean {
  return (
    firstHeaderValue(request, 'x-forwarded-proto') === 'https' || request.url.startsWith('https://')
  )
}

function cookieSecurityAttrs(request: Request): string[] {
  if (isCreativeDomainHost(request)) return ['Domain=.creativeplatform.xyz', 'Secure']
  return isHttpsRequest(request) ? ['Secure'] : []
}

function buildAdFreeSetCookieHeader(request: Request, active: boolean): string {
  const entry = active
    ? `${AD_FREE_COOKIE_NAME}=1; Max-Age=${AD_FREE_COOKIE_MAX_AGE}`
    : `${AD_FREE_COOKIE_NAME}=; Max-Age=0`
  return [entry, 'Path=/', 'SameSite=Lax', ...cookieSecurityAttrs(request)].join('; ')
}

function extractAccountWalletAddress(account: unknown): string | null {
  if (!account || typeof account !== 'object') return null
  const rec = account as { type?: unknown; address?: unknown }
  if (!WALLET_ACCOUNT_TYPES.has(String(rec.type))) return null
  return normalizeEvmAddress(rec.address)
}

async function resolveVerifiedWallets(client: PrivyClient, token: string): Promise<string[]> {
  const claims = await client.verifyAuthToken(token)
  const user = await client.getUserById(claims.userId)
  return user.linkedAccounts
    .map(extractAccountWalletAddress)
    .filter((addr): addr is string => addr !== null)
}

async function authenticateWallets(
  request: Request,
): Promise<{ wallets: string[] } | { response: Response }> {
  const client = getPrivyClient()
  if (!client) {
    return {
      response: Response.json(
        { error: 'Privy server auth is not configured' },
        { status: 500, headers: NO_STORE },
      ),
    }
  }
  const token = getBearerToken(request)
  if (!token) {
    return {
      response: Response.json(
        { error: 'Missing authorization token' },
        { status: 401, headers: NO_STORE },
      ),
    }
  }
  try {
    return { wallets: await resolveVerifiedWallets(client, token) }
  } catch {
    return {
      response: Response.json(
        { error: 'Invalid authorization token' },
        { status: 401, headers: NO_STORE },
      ),
    }
  }
}

async function readSmartAccountAddress(request: Request): Promise<string | null> {
  const body = (await request.json().catch(() => null)) as { smartAccountAddress?: unknown } | null
  return normalizeEvmAddress(body?.smartAccountAddress)
}

function jsonWithAdFreeCookie(
  request: Request,
  result: { adFree: boolean; tier: string | null },
): Response {
  return Response.json(result, {
    status: 200,
    headers: {
      ...NO_STORE,
      'Set-Cookie': buildAdFreeSetCookieHeader(request, result.adFree),
    },
  })
}

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateWallets(request)
  if ('response' in auth) return auth.response

  const smartAccount = await readSmartAccountAddress(request)
  const wallets = smartAccount ? [...auth.wallets, smartAccount] : auth.wallets
  return jsonWithAdFreeCookie(request, await hasActiveCreativePass(wallets))
}

export async function DELETE(request: Request): Promise<Response> {
  return jsonWithAdFreeCookie(request, { adFree: false, tier: null })
}
