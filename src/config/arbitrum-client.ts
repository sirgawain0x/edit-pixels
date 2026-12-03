import { arbitrum } from 'viem/chains'
import { createPublicClient, http } from 'viem'
import { getAlchemyProxyUrl } from '@/config/alchemy'

/**
 * Read-only viem public client for Arbitrum One (routed through `/api/alchemy-rpc`).
 */
export function getArbitrumPublicClient() {
  return createPublicClient({
    chain: arbitrum,
    transport: http(getAlchemyProxyUrl('arbitrum')),
  })
}

export { arbitrum as arbitrumChain }
