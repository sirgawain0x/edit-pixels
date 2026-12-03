import { arbitrum, base } from 'viem/chains'

export type AlchemyProxyTarget = 'wallet' | 'base' | 'arbitrum'

/**
 * Same-origin server proxy for Alchemy JSON-RPC and Smart Wallet calls.
 * Keeps `ALCHEMY_API_KEY` and `ALCHEMY_POLICY_ID` private on the server.
 */
export function getAlchemyProxyUrl(target: AlchemyProxyTarget): string {
  const path = `/api/alchemy-rpc?target=${target}`
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${path}`
  }
  return path
}

/** Resolve chain read RPC URL via the server-side Alchemy proxy when supported. */
export function getChainReadRpcUrl(chainId: number, fallbackUrl?: string): string | undefined {
  if (chainId === base.id) return getAlchemyProxyUrl('base')
  if (chainId === arbitrum.id) return getAlchemyProxyUrl('arbitrum')
  return fallbackUrl
}

export const ALCHEMY_GAS_POLICY_TYPE = (import.meta.env.VITE_ALCHEMY_GAS_POLICY_TYPE ?? 'none') as
  | 'none'
  | 'usdc'
  | 'erc20'
  | 'sponsored'
