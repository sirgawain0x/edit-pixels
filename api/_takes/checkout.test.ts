import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { GET, HEAD, POST } from '../director-takes.js'
import type { Account, Batch } from './store.js'
const id = 'e72e1b35-b2e7-4d52-9dca-857205fbcaf7'
const owner = '0x' + '4'.repeat(40)
const txHash = '0x' + '3'.repeat(64)
let batch: Batch
let account: Account
const verify = vi.fn()
const claim = vi.fn()
const dispatch = vi.fn()
vi.mock('../_pixels-generate-api-auth.js', () => ({
  authorizePixelsGeneratePost: async (r: Request) => ({
    ok: true,
    auth: { signer: owner },
    body: await r.json(),
  }),
}))
vi.mock('../_rate-limit.js', () => ({ checkPixelsRateLimits: () => null }))
vi.mock('../director-billing.js', () => ({
  verifyDirectorPayment: (...args: unknown[]) => verify(...args),
}))
vi.mock('../_payment-ledger.js', () => ({
  claimPaymentTxLogForPurpose: (...args: unknown[]) => claim(...args),
}))
const serveMock = vi.fn()
vi.mock('./media.js', () => ({
  serve: (...args: unknown[]) => serveMock(...args),
  beginUpload: vi.fn(),
  mediaLink: vi.fn(),
  outputName: vi.fn(),
  validateSource: vi.fn(),
}))
vi.mock('./worker.js', () => ({ dispatch: () => dispatch() }))
vi.mock('./store.js', () => ({
  orderKey: (x: string) => x,
  read: () => ({ value: structuredClone(batch) }),
  mutate: async (_id: string, _owner: string, callback: (b: Batch, a: Account) => void) => {
    const b = structuredClone(batch),
      a = structuredClone(account)
    callback(b, a)
    batch = b
    account = a
    return batch
  },
}))
const confirm = () =>
  POST(
    new Request('https://example.test', {
      method: 'POST',
      body: JSON.stringify({ action: 'confirm', id, txHash }),
    }),
  )
beforeEach(() => {
  vi.clearAllMocks()
  dispatch.mockResolvedValue(undefined)
  batch = {
    owner,
    id,
    projectId: 'p',
    lines: [],
    scenes: [],
    tasks: {},
    state: 'reserved',
    due: '10',
    applied: '20',
    created: Date.now() - 500,
    expires: Date.now() + 50000,
  }
  account = { balance: '20', reservation: { id, amount: '20', until: batch.expires } }
  verify.mockResolvedValue({ ok: true, amountWei: 10n, blockTimestampMs: Date.now(), logIndex: 4 })
  claim.mockResolvedValue({ ok: true })
})
it('checks the remaining payment and consumes a reservation just once', async () => {
  expect((await confirm()).ok).toBe(true)
  expect((await confirm()).ok).toBe(true)
  expect(verify).toHaveBeenCalledWith(
    expect.objectContaining({ minAmountWei: 10n, verifiedSignerAddress: owner }),
  )
  expect(claim).toHaveBeenCalledTimes(1)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(account).toEqual({ balance: '0' })
  expect(batch.receipt).toBe(txHash + ':4')
})
it('does not require a transfer for a fully credited order', async () => {
  batch.due = '0'
  account.balance = '25'
  expect((await confirm()).ok).toBe(true)
  expect(verify).not.toHaveBeenCalled()
  expect(account.balance).toBe('5')
})
it('does not consume a different reservation', async () => {
  batch.due = '0'
  account.reservation!.id = 'other'
  expect((await confirm()).ok).toBe(false)
  expect(account.balance).toBe('20')
  expect(dispatch).not.toHaveBeenCalled()
})
it('rejects reuse of another order payment', async () => {
  claim.mockResolvedValue({ ok: false, reason: 'used' })
  expect((await confirm()).status).toBe(402)
  expect(account.balance).toBe('20')
  expect(dispatch).not.toHaveBeenCalled()
})
it('keeps paid state if dispatch is interrupted', async () => {
  dispatch.mockRejectedValue(new Error('offline'))
  expect((await confirm()).ok).toBe(true)
  expect(batch.state).toBe('paid')
  expect(account.balance).toBe('0')
})
it('does not expose another account’s order', async () => {
  batch.owner = 'someone else'
  expect((await confirm()).status).toBe(404)
  expect(verify).not.toHaveBeenCalled()
})

it('credits a delayed transfer once when a different checkout has reserved the balance', async () => {
  account.reservation!.id = 'other'
  await confirm()
  await confirm()
  expect(batch.state).toBe('credited')
  expect(account.balance).toBe('30')
  expect(account.reservation!.id).toBe('other')
  expect(dispatch).not.toHaveBeenCalled()
})

it('treats confirm retries on an already-credited order as idempotent', async () => {
  batch.state = 'credited'
  const res = await confirm()
  expect(res.ok).toBe(true)
  expect((await res.json()).state).toBe('credited')
  expect(dispatch).not.toHaveBeenCalled()
})

it('allows cancelling an unpaid reservation even when admissions are paused', async () => {
  delete process.env.TAKES_ENABLED
  const res = await POST(
    new Request('https://example.test', {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel', id }),
    }),
  )
  expect(res.ok).toBe(true)
  expect(batch.state).toBe('quoted')
  expect(account.reservation).toBeUndefined()
})

it('delegates GET and HEAD media requests with Range support to serve()', async () => {
  const mediaToken = '11111111-1111-4111-8111-111111111111'
  serveMock.mockImplementation(async (_token: string, req?: Request) => {
    return new Response(req?.method === 'HEAD' ? null : 'bytes', {
      status: req?.headers.get('range') ? 206 : 200,
    })
  })
  const getReq = new Request(`https://example.test/api/director-takes?media=${mediaToken}`, {
    method: 'GET',
    headers: { Range: 'bytes=0-4' },
  })
  const getRes = await GET(getReq)
  expect(getRes.status).toBe(206)
  expect(serveMock).toHaveBeenCalledWith(mediaToken, getReq)

  const headReq = new Request(`https://example.test/api/director-takes?media=${mediaToken}`, {
    method: 'HEAD',
  })
  const headRes = await HEAD(headReq)
  expect(headRes.status).toBe(200)
  expect(await headRes.text()).toBe('')
  expect(serveMock).toHaveBeenCalledWith(mediaToken, headReq)
})

afterEach(() => {
  vi.unstubAllEnvs()
})
