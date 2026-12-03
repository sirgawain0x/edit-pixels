/// <reference types="node" />

import { fallback, http, type HttpTransportConfig } from 'viem'

/** Base mainnet reads for billing. An unavailable provider must not prevent receipt recovery. */
export function baseBillingTransport(config?: HttpTransportConfig) {
  const publicRpc = http('https://mainnet.base.org', config)
  const key = process.env.ALCHEMY_API_KEY?.trim() || process.env.VITE_ALCHEMY_API_KEY?.trim()
  if (!key) return publicRpc

  return fallback([http(`https://base-mainnet.g.alchemy.com/v2/${key}`, config), publicRpc])
}
