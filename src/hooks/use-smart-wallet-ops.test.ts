import { describe, expect, it, vi } from 'vitest'
import type { Hex } from 'viem'
import { primaryTxHashFromCallsStatus } from '@/hooks/calls-status-tx-hash'

const WALLET = vi.hoisted(() => ({
  prepareCalls: vi.fn(),
  signPreparedCalls: vi.fn(),
  sendPreparedCalls: vi.fn(),
  waitForCallsStatus: vi.fn(),
}))

vi.mock('react', () => ({
  useCallback: (fn: unknown) => fn,
}))

vi.mock('@/context/wallet-context', () => ({
  useWalletContext: () => ({
    smartWalletClient: WALLET,
    chain: { id: 8453 },
    account: '0x1111111111111111111111111111111111111111',
  }),
}))

vi.mock('@/config/gas-sponsorship', () => ({
  buildGasPaymasterCapabilities: () => ({ paymasterService: { policyId: 'test' } }),
}))

import { useSmartWalletOps } from '@/hooks/use-smart-wallet-ops'

const TX = `0x${'ab'.repeat(32)}` as Hex

describe('useSmartWalletOps', () => {
  it('invokes onSubmitted before waiting and still calls it when the wait fails', async () => {
    const { sendOps } = useSmartWalletOps()
    const onSubmitted = vi.fn()
    const order: string[] = []

    WALLET.prepareCalls.mockResolvedValue({ type: 'standard', calls: [] })
    WALLET.signPreparedCalls.mockResolvedValue({})
    WALLET.sendPreparedCalls.mockImplementation(async () => {
      order.push('send')
      return { id: 'call-batch-1' }
    })
    WALLET.waitForCallsStatus.mockImplementation(async () => {
      order.push('wait')
      throw new Error('wait timeout')
    })

    await expect(
      sendOps(
        [{ target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', data: '0x', value: 0n }],
        {
          onSubmitted: (info) => {
            order.push('onSubmitted')
            onSubmitted(info)
          },
        },
      ),
    ).rejects.toThrow('wait timeout')

    expect(onSubmitted).toHaveBeenCalledWith({ callId: 'call-batch-1' })
    expect(order).toEqual(['send', 'onSubmitted', 'wait'])
  })

  it('returns callId and txHash on success', async () => {
    const { sendOps } = useSmartWalletOps()
    WALLET.prepareCalls.mockResolvedValue({ type: 'standard', calls: [] })
    WALLET.signPreparedCalls.mockResolvedValue({})
    WALLET.sendPreparedCalls.mockResolvedValue({ id: 'call-batch-2' })
    WALLET.waitForCallsStatus.mockResolvedValue({
      status: 'success',
      statusCode: 200,
      receipts: [{ transactionHash: TX }],
    })

    const result = await sendOps([
      { target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', data: '0x', value: 0n },
    ])

    expect(result).toEqual({ callId: 'call-batch-2', txHash: TX, txHashes: [TX] })
    expect(primaryTxHashFromCallsStatus({ status: 'success', receipts: [{ transactionHash: TX }] } as never)).toBe(TX)
  })

  it.each([400, 600] as const)(
    'surfaces generic transaction failure for EIP-5792 status %i',
    async (statusCode) => {
      const { sendOps } = useSmartWalletOps()
      WALLET.prepareCalls.mockResolvedValue({ type: 'standard', calls: [] })
      WALLET.signPreparedCalls.mockResolvedValue({})
      WALLET.sendPreparedCalls.mockResolvedValue({ id: 'call-batch-fail' })
      WALLET.waitForCallsStatus.mockResolvedValue({ status: 'failure', statusCode })

      try {
        await sendOps([
          { target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', data: '0x', value: 0n },
        ])
        expect.unreachable('expected send to fail')
      } catch (error) {
        expect(error).toBeInstanceOf(Error)
        const message = (error as Error).message
        expect(message).toBe(`Transaction failed (status ${statusCode})`)
        expect(message).not.toContain('Retry verification without paying again')
      }
    },
  )

  it('still waits for confirmation when onSubmitted throws', async () => {
    const { sendOps } = useSmartWalletOps()
    WALLET.prepareCalls.mockResolvedValue({ type: 'standard', calls: [] })
    WALLET.signPreparedCalls.mockResolvedValue({})
    WALLET.sendPreparedCalls.mockResolvedValue({ id: 'call-batch-3' })
    WALLET.waitForCallsStatus.mockResolvedValue({
      status: 'success',
      statusCode: 200,
      receipts: [{ transactionHash: TX }],
    })

    const result = await sendOps(
      [{ target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', data: '0x', value: 0n }],
      {
        onSubmitted: () => {
          throw new Error('storage blew up')
        },
      },
    )

    expect(WALLET.waitForCallsStatus).toHaveBeenCalled()
    expect(result.txHash).toBe(TX)
  })
})