import { describe, expect, it, vi } from 'vitest'
import { executeSendSmartWalletOps } from '@/hooks/smart-wallet-send-ops'

const CLIENT = vi.hoisted(() => ({
  prepareCalls: vi.fn(),
  signPreparedCalls: vi.fn(),
  sendPreparedCalls: vi.fn(),
  waitForCallsStatus: vi.fn(),
  signSignatureRequest: vi.fn(),
}))

vi.mock('@/config/gas-sponsorship', () => ({
  buildGasPaymasterCapabilities: () => ({ paymasterService: { policyId: 'test' } }),
}))

const ACCOUNT = '0x1111111111111111111111111111111111111111' as const
const OP = {
  target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' as const,
  data: '0x' as const,
  value: 0n,
}

const VERIFY_AGAIN = 'Retry verification without paying again'

function mockSendPipeline(status: unknown) {
  CLIENT.prepareCalls.mockResolvedValue({ type: 'standard', calls: [] })
  CLIENT.signPreparedCalls.mockResolvedValue({})
  CLIENT.sendPreparedCalls.mockResolvedValue({ id: 'call-batch' })
  CLIENT.waitForCallsStatus.mockResolvedValue(status)
}

describe('executeSendSmartWalletOps calls status confirmation', () => {
  it.each([400, 600] as const)(
    'uses generic failure for status %i on default sends',
    async (statusCode) => {
      mockSendPipeline({ status: 'failure', statusCode })
      try {
        await executeSendSmartWalletOps(CLIENT as never, ACCOUNT, { id: 8453 } as never, [OP])
        expect.unreachable('expected send to fail')
      } catch (error) {
        expect(error).toBeInstanceOf(Error)
        const message = (error as Error).message
        expect(message).toBe(`Transaction failed (status ${statusCode})`)
        expect(message).not.toContain(VERIFY_AGAIN)
      }
    },
  )

  it.each([400, 600] as const)(
    'keeps checkout verify messaging for status %i when checkout mode is set',
    async (statusCode) => {
      mockSendPipeline({ status: 'failure', statusCode })
      await expect(
        executeSendSmartWalletOps(CLIENT as never, ACCOUNT, { id: 8453 } as never, [OP], {
          callsStatusConfirmation: 'checkout',
        }),
      ).rejects.toThrow(VERIFY_AGAIN)
    },
  )
})