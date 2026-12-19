import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { predictPixelsSmartAccountForSigner } from './_pixels-smart-account.js'
import {
  applyPaymasterToPrepareCallsParam,
  applyServerPaymasterPolicy,
  buildPaymasterServiceCapability,
  parsePrepareCallsFromAddress,
  prepareCallsFromMatchesLinkedSignerSmartAccount,
  readServerPaymasterPolicyId,
  stripSpoofedPaymasterCapabilities,
} from './alchemy-paymaster-policy.js'

const SIGNER = '0x1111111111111111111111111111111111111111'
const SMART = predictPixelsSmartAccountForSigner(SIGNER)

beforeEach(() => {
  vi.stubEnv('ALCHEMY_POLICY_ID', 'server-policy-id')
  vi.stubEnv('ALCHEMY_GAS_POLICY_TYPE', 'erc20')
  vi.stubEnv('ALCHEMY_GAS_MAX_USDC6', '1000000')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('readServerPaymasterPolicyId', () => {
  it('returns ALCHEMY_POLICY_ID and ignores VITE_ALCHEMY_POLICY_ID', () => {
    vi.stubEnv('ALCHEMY_POLICY_ID', '')
    vi.stubEnv('VITE_ALCHEMY_POLICY_ID', 'vite-policy')
    expect(readServerPaymasterPolicyId()).toBeNull()
  })
})

describe('prepareCallsFromMatchesLinkedSignerSmartAccount', () => {
  it('matches any linked signer SMA', () => {
    const embedded = '0x3333333333333333333333333333333333333333'
    const embeddedSma = predictPixelsSmartAccountForSigner(embedded)
    const external = '0x2222222222222222222222222222222222222222'

    expect(
      prepareCallsFromMatchesLinkedSignerSmartAccount(embeddedSma, [external, embedded]),
    ).toBe(true)
    expect(
      prepareCallsFromMatchesLinkedSignerSmartAccount(
        predictPixelsSmartAccountForSigner('0x4444444444444444444444444444444444444444'),
        [SIGNER],
      ),
    ).toBe(false)
  })
})

describe('buildPaymasterServiceCapability', () => {
  it('returns null when no server policy id is configured', () => {
    vi.stubEnv('ALCHEMY_POLICY_ID', '')
    expect(buildPaymasterServiceCapability(8453)).toBeNull()
  })

  it('builds erc20 paymaster payload for Base', () => {
    expect(buildPaymasterServiceCapability(8453)).toEqual({
      policyId: 'server-policy-id',
      erc20: {
        tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        maxTokenAmount: '0xf4240',
        postOpSettings: { autoApprove: true },
      },
    })
  })
})

describe('stripSpoofedPaymasterCapabilities', () => {
  it('removes paymasterService but keeps other capabilities', () => {
    expect(
      stripSpoofedPaymasterCapabilities({
        paymasterService: { policyId: 'spoof' },
        other: true,
      }),
    ).toEqual({ other: true })
  })
})

describe('applyPaymasterToPrepareCallsParam', () => {
  it('injects paymaster when from matches a linked signer SMA', () => {
    const result = applyPaymasterToPrepareCallsParam(
      {
        chainId: '0x2105',
        from: SMART,
        calls: [],
        capabilities: { paymasterService: { policyId: 'spoof' } },
      },
      [SIGNER],
    )
    expect(result.capabilities?.paymasterService).toMatchObject({ policyId: 'server-policy-id' })
  })

  it('strips paymaster when from does not match', () => {
    const result = applyPaymasterToPrepareCallsParam(
      {
        chainId: '0x2105',
        from: '0xdeaddeaddeaddeaddeaddeaddeaddeaddead0001',
        calls: [],
      },
      [SIGNER],
    )
    expect(result.capabilities).toBeUndefined()
  })
})

describe('applyServerPaymasterPolicy', () => {
  it('no-ops methods outside PAYMASTER_FROM_BOUND_METHODS', () => {
    const payload = { method: 'wallet_requestAccount', params: [] }
    expect(applyServerPaymasterPolicy(payload, [SIGNER])).toBe(payload)
  })

  it('applies the same from binding on wallet_requestQuote_v0', () => {
    const payload = {
      method: 'wallet_requestQuote_v0',
      params: [
        {
          chainId: '0x2105',
          from: SMART,
          fromToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          toToken: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEee',
        },
      ],
    }
    const patched = applyServerPaymasterPolicy(payload, [SIGNER])
    expect(patched.params?.[0]?.capabilities?.paymasterService).toMatchObject({
      policyId: 'server-policy-id',
    })
  })

  it('parses from via parsePrepareCallsFromAddress', () => {
    expect(parsePrepareCallsFromAddress({ from: SMART })).toBe(SMART)
    expect(parsePrepareCallsFromAddress({ from: 'not-an-address' })).toBeNull()
  })
})