import { base } from 'viem/chains'
import { createPublicClient, http } from 'viem'
import { getAlchemyProxyUrl } from '@/config/alchemy'

/**
 * Read-only viem public client for Base mainnet (routed through `/api/alchemy-rpc`).
 */
export function getBasePublicClient() {
  return createPublicClient({
    chain: base,
    transport: http(getAlchemyProxyUrl('base')),
  })
}

export { base as baseChain }
