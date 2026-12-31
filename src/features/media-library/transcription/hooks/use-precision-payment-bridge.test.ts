import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { getPrecisionPayment } from '../lib/precision-payment'
import { submitPrecisionJob } from '../services/precision-transcription-client'
import { usePrecisionPaymentBridge } from './use-precision-payment-bridge'

const wallet = vi.hoisted(() => ({
  account: '0x1111111111111111111111111111111111111111',
  signerAddress: '0x2222222222222222222222222222222222222222',
}))

vi.mock('@/context/wallet-context', () => ({ useWalletContext: () => wallet }))
vi.mock('@/hooks/use-smart-wallet-ops', () => ({
  useSmartWalletOps: () => ({ ready: true, sendOps: async () => ({ txHash: '0xfeed' }) }),
}))
vi.mock('@/shared/web3/build-metoken-payment-op', () => ({ buildCrtvaiTransferOp: vi.fn() }))

it('submits the smart account that paid even if the wallet changes before upload finishes', async () => {
  const payerAddress = wallet.account
  const { rerender, unmount } = renderHook(usePrecisionPaymentBridge)
  try {
    const payment = await getPrecisionPayment()({
      jobId: 'job-1',
      free: false,
      minCrtvaiWei: '123',
      priceUsd: 0.01,
    })
    wallet.account = '0x3333333333333333333333333333333333333333'
    rerender()
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}))
    await submitPrecisionJob({
      jobId: 'job-1',
      payment,
      files: [{ index: 0, uri: 'gs://bucket/part.wav' }],
      fetchImpl,
    })
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({
      paymentTxHash: '0xfeed',
      payerAddress,
    })
  } finally {
    unmount()
    wallet.account = payerAddress
  }
})
