import { describe, expect, it } from 'vitest'
import type { GetCallsStatusReturnType } from 'viem/actions'
import type { Hex } from 'viem'
import {
  CheckoutPaymentTerminalError,
  checkoutStatusWaitError,
  classifyEip5792CheckoutStatus,
  readEip5792CallsStatusCode,
} from '@/routes/oauth/checkout-calls-status'
import { resolveCheckoutPaymentTxHash } from '@/routes/oauth/checkout-payment'

const WALLET = {
  signer: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  payer: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
}

const TX = `0x${'cd'.repeat(32)}` as Hex

function callsStatus(statusCode: number, status: GetCallsStatusReturnType['status'] = 'failure') {
  return { status, statusCode } as GetCallsStatusReturnType
}

async function verifyExistingPaymentError(status: GetCallsStatusReturnType): Promise<Error | null> {
  try {
    await resolveCheckoutPaymentTxHash({ ...WALLET, callId: 'batch' }, async () => status)
    return null
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

function initialWaitError(status: GetCallsStatusReturnType): Error | null {
  return checkoutStatusWaitError(status)
}

function errorKind(error: Error | null): string {
  if (!error) return 'success'
  if (error instanceof CheckoutPaymentTerminalError) return 'terminal'
  return 'verify'
}

describe('EIP-5792 wallet_getCallsStatus codes', () => {
  it('reads numeric statusCode from viem payload', () => {
    expect(readEip5792CallsStatusCode(callsStatus(400))).toBe(400)
    expect(readEip5792CallsStatusCode({ status: 'pending' } as GetCallsStatusReturnType)).toBeUndefined()
  })

  it.each([
    [100, 'pending', 'pending'],
    [200, 'success', 'success'],
    [400, 'failure', 'keep_verify'],
    [500, 'failure', 'complete_failure'],
    [600, 'failure', 'keep_verify'],
  ] as const)('classifies %i as %s', (code, mapped, outcome) => {
    expect(classifyEip5792CheckoutStatus(callsStatus(code, mapped))).toBe(outcome)
  })

  it.each([400, 500, 600] as const)(
    'initial wait and verify agree on status %i',
    async (statusCode) => {
      const payload = callsStatus(statusCode, 'failure')
      expect(errorKind(initialWaitError(payload))).toBe(
        errorKind(await verifyExistingPaymentError(payload)),
      )
    },
  )

  it('resolves txHash on 200 for verify', async () => {
    const resolved = await resolveCheckoutPaymentTxHash(
      { ...WALLET, callId: 'ok' },
      async () =>
        ({
          status: 'success',
          statusCode: 200,
          receipts: [{ transactionHash: TX }],
        }) as GetCallsStatusReturnType,
    )
    expect(resolved.txHash).toBe(TX)
  })

  it('keeps verify when statusCode is missing', async () => {
    const payload = { status: 'failure' } as GetCallsStatusReturnType
    expect(errorKind(initialWaitError(payload))).toBe('verify')
    expect(errorKind(await verifyExistingPaymentError(payload))).toBe('verify')
  })
})