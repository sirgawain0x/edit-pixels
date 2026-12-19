import { describe, expect, it, vi } from 'vitest'
import { submitCheckoutUsdcPayment } from '@/routes/oauth/mcp-checkout-flow'
import type { Hex } from 'viem'
import { CheckoutPaymentTerminalError } from '@/routes/oauth/checkout-calls-status'
import {
  createCheckoutPendingStore,
  hasCheckoutPaymentPending,
  isTerminalSendOpsFailure,
  payCheckoutUsdcTransfer,
  preflightCheckoutPaymentStorage,
  readStoredCheckoutPayment,
  resolveCheckoutPaymentTxHash,
  shouldClearCheckoutPendingOnError,
} from '@/routes/oauth/checkout-payment'

const WALLET = {
  signer: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  payer: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
}

const KEY = 'pixels:mcp-checkout-usdc:test-user:test-quote'

const TX = `0x${'cd'.repeat(32)}` as Hex

function mockStorage(overrides?: Partial<Storage>): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
    ...overrides,
  } as Storage
}

describe('checkout payment persistence', () => {
  it.each(['acquisition', 'read'])(
    'handles blocked storage %s without sending funds',
    async (failure) => {
      function denied(): never {
        throw new DOMException('Storage blocked', 'SecurityError')
      }
      const blocked = mockStorage({ getItem: denied })
      const storage = failure === 'acquisition' ? denied : () => blocked
      const pending = createCheckoutPendingStore(storage, KEY)
      expect(pending.read()).toBeNull()
      const sendOps = vi.fn()
      await expect(
        submitCheckoutUsdcPayment({
          storage,
          storageKey: KEY,
          pending,
          paymentWallet: WALLET,
          buildOp: vi.fn(),
          sendOps,
        }),
      ).rejects.toThrow(/Allow storage/)
      expect(sendOps).not.toHaveBeenCalled()

      const receipt = { ...WALLET, callId: 'in-tab' }
      pending.remember(receipt)
      expect(pending.read()).toEqual(receipt)
      pending.clear()
      expect(pending.read()).toBeNull()
    },
  )

  it('recovers a receipt when storage becomes readable again before transfer', async () => {
    const storage = mockStorage()
    const pending = createCheckoutPendingStore(storage, KEY)
    vi.spyOn(storage, 'getItem').mockImplementationOnce(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    expect(pending.read()).toBeNull()
    const receipt = { ...WALLET, callId: 'other-tab' }
    storage.setItem(KEY, JSON.stringify(receipt))
    const sendOps = vi.fn()
    await expect(
      submitCheckoutUsdcPayment({
        storage: () => storage,
        storageKey: KEY,
        pending,
        paymentWallet: WALLET,
        buildOp: vi.fn(),
        sendOps,
      }),
    ).rejects.toThrow(/already pending/)
    expect(sendOps).not.toHaveBeenCalled()
    expect(pending.read()).toEqual(receipt)
  })

  it('treats stored call ids as pending and hides pay', () => {
    const stored = JSON.stringify({ ...WALLET, callId: 'batch-abc' })
    expect(readStoredCheckoutPayment(stored)).toEqual({ ...WALLET, callId: 'batch-abc' })
    expect(hasCheckoutPaymentPending(readStoredCheckoutPayment(stored))).toBe(true)
    expect(readStoredCheckoutPayment('null')).toBeNull()
  })

  it('persists the call id when confirmation wait fails after submit and keeps storage', async () => {
    const storage = mockStorage()
    const store = createCheckoutPendingStore(storage, KEY)
    const onSubmitted = (payment: Parameters<typeof store.remember>[0]) => store.remember(payment)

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

    expect(store.read()).toEqual({ ...WALLET, callId: 'batch-timeout' })
    expect(storage.getItem(KEY)).toBe(JSON.stringify({ ...WALLET, callId: 'batch-timeout' }))
    expect(hasCheckoutPaymentPending(store.read())).toBe(true)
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
    expect(shouldClearCheckoutPendingOnError(new Error('network blip'))).toBe(false)
  })

  it('treats terminal failure status codes as fatal and clearable', async () => {
    const storage = mockStorage()
    storage.setItem(KEY, JSON.stringify({ ...WALLET, callId: 'batch-fail' }))
    const store = createCheckoutPendingStore(storage, KEY)
    const getCallsStatus = vi.fn().mockResolvedValue({ status: 'failure', statusCode: 500 })

    await expect(
      resolveCheckoutPaymentTxHash({ ...WALLET, callId: 'batch-fail' }, getCallsStatus),
    ).rejects.toBeInstanceOf(CheckoutPaymentTerminalError)

    store.clear()
    expect(store.read()).toBeNull()
    expect(storage.getItem(KEY)).toBeNull()
  })

  it('does not clear on partial or offchain failure codes', async () => {
    const getCallsStatus = vi.fn().mockResolvedValue({ status: 'failure', statusCode: 600 })
    await expect(
      resolveCheckoutPaymentTxHash({ ...WALLET, callId: 'batch-partial' }, getCallsStatus),
    ).rejects.toThrow('Retry verification without paying again')
    expect(shouldClearCheckoutPendingOnError(new Error('Retry verification'))).toBe(false)
  })

  it('clears only on EIP-5792 status 500 wait errors, not timeouts or 400/600', () => {
    expect(isTerminalSendOpsFailure(new Error('Transaction failed (status 500)'))).toBe(true)
    expect(isTerminalSendOpsFailure(new Error('Transaction failed (status 400)'))).toBe(false)
    expect(isTerminalSendOpsFailure(new Error('Transaction failed (status 600)'))).toBe(false)
    expect(isTerminalSendOpsFailure(new Error('wait timeout'))).toBe(false)
    expect(shouldClearCheckoutPendingOnError(new Error('wait timeout'))).toBe(false)
  })

  it('preflight does not remove an existing saved call id on the checkout key', () => {
    const storage = mockStorage()
    const saved = JSON.stringify({ ...WALLET, callId: 'batch-other-tab' })
    storage.setItem(KEY, saved)
    preflightCheckoutPaymentStorage(storage, KEY)
    expect(storage.getItem(KEY)).toBe(saved)
  })

  it('blocks send when storage preflight fails', async () => {
    const storage = mockStorage({
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    })

    expect(() => preflightCheckoutPaymentStorage(storage, KEY)).toThrow(
      /could not save payment progress/,
    )

    const sendOps = vi.fn()
    let reachedSend = false
    try {
      preflightCheckoutPaymentStorage(storage, KEY)
      reachedSend = true
      await payCheckoutUsdcTransfer({
        paymentWallet: WALLET,
        buildOp: () => ({
          target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
          data: '0x',
          value: 0n,
        }),
        sendOps,
        onSubmitted: () => undefined,
      })
    } catch {
      // expected from preflight
    }
    expect(reachedSend).toBe(false)
    expect(sendOps).not.toHaveBeenCalled()
  })

  it('still finishes sendOps when rememberPending cannot write storage', async () => {
    const storage = mockStorage({
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    })
    const store = createCheckoutPendingStore(storage, KEY)
    const sendOps = vi.fn(async (_ops, options) => {
      options?.onSubmitted?.({ callId: 'batch-storage-fail' })
      return { callId: 'batch-storage-fail', txHash: TX, txHashes: [TX] }
    })

    const payment = await payCheckoutUsdcTransfer({
      paymentWallet: WALLET,
      buildOp: () => ({
        target: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        data: '0x',
        value: 0n,
      }),
      sendOps,
      onSubmitted: (p) => store.remember(p),
    })

    expect(payment.txHash).toBe(TX)
    expect(store.sessionPayment()?.callId).toBe('batch-storage-fail')
  })

  it('keeps session call id when persistence throws during rememberPending', async () => {
    const storage = mockStorage({
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    })
    const store = createCheckoutPendingStore(storage, KEY)

    store.remember({ ...WALLET, callId: 'batch-mem' })

    expect(store.sessionPayment()).toEqual({ ...WALLET, callId: 'batch-mem' })
    expect(store.read()).toEqual({ ...WALLET, callId: 'batch-mem' })
    expect(storage.getItem(KEY)).toBeNull()
  })
})
