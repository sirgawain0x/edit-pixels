import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import type { Batch, Account } from './store.js'
import { work, sweep, dispatch } from './worker.js'
import { prices, allocate } from './order.js'
import { Rejected } from './providers.js'
const create = vi.fn()
const check = vi.fn()
const review = vi.fn()
const googleMock = vi.fn()
let batch: Batch
let account: Account
vi.mock('./store.js', () => ({
  Conflict: class extends Error {},
  google: (...args: unknown[]) => googleMock(...args),
  mutate: async (_id: string, _owner: unknown, fn: (b: Batch, a: Account) => void) => {
    const next = structuredClone(batch)
    fn(next, account)
    batch = next
    return structuredClone(next)
  },
  pending: async () => [structuredClone(batch)],
}))
vi.mock('../_redis-client.js', () => ({
  getRedis: async () => ({ incr: async () => 2, get: async () => null }),
}))
vi.mock('./providers.js', () => ({
  submit: (...args: unknown[]) => create(...args),
  poll: (...args: unknown[]) => check(...args),
  review: (...args: unknown[]) => review(...args),
  Rejected: class extends Error {},
  Throttled: class extends Error {},
}))
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  const scene = {
    shotId: 'a',
    prompt: 'test',
    duration: 6,
    primary: 'seedance' as const,
    ratio: '16:9',
    pair: true,
  }
  batch = {
    owner: 'owner',
    id: 'order',
    state: 'paid',
    settledAt: Date.now(),
    created: Date.now(),
    expires: 1,
    applied: '0',
    due: '10000',
    projectId: 'p',
    scenes: [scene],
    tasks: {},
    lines: allocate(prices([scene], 10000, 80000), 10000n),
  }
  account = { balance: '0' }
  create.mockResolvedValue('job')
  check.mockResolvedValue(true)
  review.mockResolvedValue({ winner: 'muse', reason: 'Better motion' })
  googleMock.mockResolvedValue(Response.json({}))
})
afterEach(() => vi.useRealTimers())
it('stores remote ids, polls once per lease, and starts review after both arrive', async () => {
  await work('order', '0-seedance')
  await work('order', '0-muse')
  await expect(work('order', '0-muse')).rejects.toThrow('stale')
  await expect(work('order', '0-review')).rejects.toThrow('stale')
  vi.advanceTimersByTime(20000)
  await work('order', '0-seedance')
  await work('order', '0-muse')
  await work('order', '0-review')
  await expect(work('order', '0-review')).rejects.toThrow('stale')
  expect(batch.state).toBe('complete')
  expect(account.performance?.muse?.reviewWins).toBe(1)
  expect(create).toHaveBeenCalledTimes(2)
  expect(check).toHaveBeenCalledTimes(2)
  expect(review).toHaveBeenCalledTimes(1)
})
it('continues with one delivered result and restores both undelivered lines', async () => {
  create.mockRejectedValueOnce(new Rejected())
  await work('order', '0-muse')
  await work('order', '0-seedance')
  vi.advanceTimersByTime(20000)
  await work('order', '0-seedance')
  expect(batch.state).toBe('complete')
  expect(BigInt(account.balance)).toBe(10000n - BigInt(batch.lines[0]!.wei))
  expect(review).not.toHaveBeenCalled()
})
it('quarantines timeouts instead of repeating a paid submission', async () => {
  create.mockRejectedValueOnce(new Error('timeout'))
  await work('order', '0-muse')
  await sweep()
  await expect(work('order', '0-muse')).rejects.toThrow('stale')
  expect(create).toHaveBeenCalledTimes(1)
  expect(batch.lines[1]?.state).toBe('uncertain')
})
it('retries a failed download without repeating a paid submission', async () => {
  check.mockRejectedValueOnce(new Error('lost connection'))
  await work('order', '0-muse')
  vi.advanceTimersByTime(20000)
  await work('order', '0-muse')
  vi.advanceTimersByTime(30000)
  await work('order', '0-muse')
  expect(create).toHaveBeenCalledTimes(1)
  expect(batch.lines[1]?.state).toBe('ready')
})

it('treats duplicate Cloud Tasks names as idempotent no-ops during dispatch', async () => {
  const { Conflict } = await import('./store.js')
  googleMock.mockRejectedValueOnce(new Conflict()).mockResolvedValueOnce(Response.json({}))
  await expect(dispatch(batch)).resolves.toBeUndefined()
  expect(googleMock).toHaveBeenCalledTimes(2)
})

it('resets an overdue submitting review line back to waiting instead of quarantining it', async () => {
  batch.lines[0]!.state = 'ready'
  batch.lines[1]!.state = 'ready'
  batch.lines[2]!.state = 'submitting'
  batch.tasks['0-review'] = { lease: Date.now() - 1000, attempts: 0 }
  await sweep()
  expect(batch.lines[2]?.state).toBe('waiting')
  expect(batch.tasks['0-review']?.lease).toBe(0)
  expect(batch.tasks['0-review']?.attempts).toBe(1)
})
