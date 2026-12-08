import { describe, expect, it, vi } from 'vitest'
import type { Hex } from 'viem'
import {
  hasCheckoutPaymentPending,
  payCheckoutUsdcTransfer,
  readStoredCheckoutPayment,
  resolveCheckoutPaymentTxHash,
} from '@/routes/oauth/checkout-payment'

const WALLET = {
  signer: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  payer: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
}

const TX = `0x${'cd'.repeat(32)}` as Hex

describe('checkout payment persistence', () => {
  it('treats stored call ids as pending and hides pay', () => {
    const stored = JSON.stringify({ ...WALLET, callId: 'batch-abc' })
    expect(readStoredCheckoutPayment(stored)).toEqual({ ...WALLET, callId: 'batch-abc' })
    expect(hasCheckoutPaymentPending(readStoredCheckoutPayment(stored))).toBe(true)
    expect(readStoredCheckoutPayment('null')).toBeNull()
  })

  it('persists the call id when confirmation wait fails after submit', async () => {
    const onSubmitted = vi.fn()
    const sendOps = vi.fn(async (_ops, options) => {
      options?.onSubmitted?.({ callId: 'batch-timeout' })
      throw new Error('wait timeout')
    })

    await expect(
      payCheckoutUsdcTransfer({
        paymentWallet: WALLET,
        buildOp: () => ({
          target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
          data: '0x',
          value: 0n,
        }),
        sendOps,
        onSubmitted,
      }),
    ).rejects.toThrow('wait timeout')

    expect(onSubmitted).toHaveBeenCalledWith({ ...WALLET, callId: 'batch-timeout' })
    expect(hasCheckoutPaymentPending({ ...WALLET, callId: 'batch-timeout' })).toBe(true)
  })

  it('completes the happy path with txHash after confirmation', async () => {
    const onSubmitted = vi.fn()
    const sendOps = vi.fn(async (_ops, options) => {
      options?.onSubmitted?.({ callId: 'batch-ok' })
      return { callId: 'batch-ok', txHash: TX, txHashes: [TX] }
    })

    const payment = await payCheckoutUsdcTransfer({
      paymentWallet: WALLET,
      buildOp: () => ({
        target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        data: '0x',
        value: 0n,
      }),
      sendOps,
      onSubmitted,
    })

    expect(payment).toEqual({ ...WALLET, callId: 'batch-ok', txHash: TX })
    expect(onSubmitted).toHaveBeenCalledWith({ ...WALLET, callId: 'batch-ok' })
  })

  it('resolves txHash from a saved call id via getCallsStatus', async () => {
    const getCallsStatus = vi.fn().mockResolvedValue({
      status: 'success',
      statusCode: 200,
      receipts: [{ transactionHash: TX }],
    })

    const resolved = await resolveCheckoutPaymentTxHash(
      { ...WALLET, callId: 'batch-verify' },
      getCallsStatus,
    )

    expect(getCallsStatus).toHaveBeenCalledWith('batch-verify')
    expect(resolved.txHash).toBe(TX)
  })

  it('keeps verification pending when the call is not mined yet', async () => {
    const getCallsStatus = vi.fn().mockResolvedValue({ status: 'pending', statusCode: 100 })

    await expect(
      resolveCheckoutPaymentTxHash({ ...WALLET, callId: 'batch-pending' }, getCallsStatus),
    ).rejects.toThrow('Retry verification without paying again')
  })
})