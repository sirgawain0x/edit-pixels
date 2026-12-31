import type { Address } from 'viem'

export interface ProvisionedSmartAccount<C = unknown> {
  client: C
  address: Address
}

/** Expose/bind the SMA address only when it was provisioned on the current core client. */
export function boundSmartAccountAddress<C>(
  provisioned: ProvisionedSmartAccount<C> | undefined,
  coreClient: C | null | undefined,
): Address | undefined {
  if (coreClient == null || provisioned?.client !== coreClient) return undefined
  return provisioned.address
}