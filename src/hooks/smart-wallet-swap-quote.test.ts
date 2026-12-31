import { describe, expect, it, vi } from 'vite-plus/test'
import type { Address } from 'viem'
import { boundSmartAccountAddress } from '@/context/bound-smart-account-address'
import { bindSwapActionsToSmartAccount } from './smart-wallet-swap-quote'

const SMART_ACCOUNT = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Address
const SMART_ACCOUNT_B = '0xdddddddddddddddddddddddddddddddddddddddd' as Address
const SIGNER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as Address

function createCapturingWalletClient() {
  const requests: { method: string; params: unknown[] }[] = []
  const client = {
    account: { address: SIGNER },
    chain: { id: 8453 },
    request: vi.fn(async (req: { method: string; params: unknown[] }) => {
      requests.push(req)
      return {
        rawCalls: true,
        chainId: '0x2105',
        calls: [{ to: SIGNER, data: '0x' }],
        quote: { fromAmount: '0x1', minimumToAmount: '0x1', expiry: '0xff' },
      }
    }),
  }
  return { client: client as never, requests }
}

const quoteParams = {
  fromToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Address,
  toToken: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEee' as Address,
  fromAmount: 1_000_000n,
  chainId: 8453,
  returnRawCalls: true as const,
}

describe('bindSwapActionsToSmartAccount', () => {
  it('sends the smart account as wallet_requestQuote_v0 from on the wire', async () => {
    const { client, requests } = createCapturingWalletClient()
    const actions = bindSwapActionsToSmartAccount(client, SMART_ACCOUNT)
    await actions.requestQuoteV0(quoteParams)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.method).toBe('wallet_requestQuote_v0')
    const param = requests[0]?.params[0] as { from?: string }
    expect(param.from?.toLowerCase()).toBe(SMART_ACCOUNT.toLowerCase())
  })

  it('uses the address baked into the bound client when it changes (no stale ref)', async () => {
    const { client, requests } = createCapturingWalletClient()
    const first = bindSwapActionsToSmartAccount(client, SMART_ACCOUNT)
    const second = bindSwapActionsToSmartAccount(client, SMART_ACCOUNT_B)
    await first.requestQuoteV0(quoteParams)
    await second.requestQuoteV0(quoteParams)
    expect((requests[0]?.params[0] as { from?: string }).from?.toLowerCase()).toBe(
      SMART_ACCOUNT.toLowerCase(),
    )
    expect((requests[1]?.params[0] as { from?: string }).from?.toLowerCase()).toBe(
      SMART_ACCOUNT_B.toLowerCase(),
    )
  })

  it('rejects swap quotes when the guarded address is undefined during a client swap', async () => {
    const { client } = createCapturingWalletClient()
    const oldCore = { id: 'old' }
    const newCore = { id: 'new' }
    const guarded = boundSmartAccountAddress({ client: oldCore, address: SMART_ACCOUNT }, newCore)
    expect(guarded).toBeUndefined()
    const actions = bindSwapActionsToSmartAccount(client, guarded)
    await expect(actions.requestQuoteV0(quoteParams)).rejects.toThrow(
      'Smart account not provisioned yet',
    )
  })

  it('rejects with a promise when smart account address is missing', async () => {
    const { client } = createCapturingWalletClient()
    const actions = bindSwapActionsToSmartAccount(client, undefined)
    await expect(actions.requestQuoteV0(quoteParams)).rejects.toThrow(
      'Smart account not provisioned yet',
    )
  })

  it('defaults to the signer EOA without the binder (SDK behavior)', async () => {
    const { swapActions } = await import('@alchemy/wallet-apis/experimental')
    const { client, requests } = createCapturingWalletClient()
    const bare = swapActions(client)
    await bare.requestQuoteV0(quoteParams)
    const param = requests[0]?.params[0] as { from?: string }
    expect(param.from?.toLowerCase()).toBe(SIGNER.toLowerCase())
  })

  it('does not override an explicit account', async () => {
    const { client, requests } = createCapturingWalletClient()
    const explicit = '0xcccccccccccccccccccccccccccccccccccccccc' as Address
    const actions = bindSwapActionsToSmartAccount(client, SMART_ACCOUNT)
    await actions.requestQuoteV0({ ...quoteParams, account: explicit })
    const param = requests[0]?.params[0] as { from?: string }
    expect(param.from?.toLowerCase()).toBe(explicit.toLowerCase())
  })
})