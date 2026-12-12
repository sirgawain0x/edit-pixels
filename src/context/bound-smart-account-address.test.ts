import { describe, expect, it } from 'vite-plus/test'
import type { Address } from 'viem'
import { boundSmartAccountAddress } from './bound-smart-account-address'

const ADDR = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Address

describe('boundSmartAccountAddress', () => {
  it('returns undefined when core client is null', () => {
    const core = {}
    expect(
      boundSmartAccountAddress({ client: core, address: ADDR }, null),
    ).toBeUndefined()
  })

  it('returns undefined when provisioned client does not match core (pending client swap)', () => {
    const oldCore = { id: 'old' }
    const newCore = { id: 'new' }
    expect(
      boundSmartAccountAddress({ client: oldCore, address: ADDR }, newCore),
    ).toBeUndefined()
  })

  it('returns the address when provisioned on the current core client', () => {
    const core = { id: 'current' }
    expect(boundSmartAccountAddress({ client: core, address: ADDR }, core)).toBe(ADDR)
  })
})