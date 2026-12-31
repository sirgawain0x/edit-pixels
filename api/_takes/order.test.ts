import { describe, it, expect, vi, afterEach } from 'vitest'
import { applyBalance, prices, allocate, scenesSchema, reconcile, canRun } from './order.js'
import { musePayload, submit, Rejected, Throttled } from './providers.js'
import { decisionRequest } from './benchmark.js'
import type { TakeOrder, TakeScene } from '../../shared/director-takes.js'
const scene: TakeScene = {
  shotId: 'chorus',
  prompt: 'City street',
  ratio: '16:9',
  duration: 6,
  pair: true,
  primary: 'seedance',
}
const items = prices([scene], 10000, 80000)
function order(): TakeOrder {
  return {
    id: 'batch',
    projectId: 'project',
    scenes: [scene],
    lines: allocate(items, 10000001n),
    state: 'paid',
    created: 1,
    expires: 2,
    applied: '0',
    due: '10000001',
  }
}
describe('approved take orders', () => {
  it('quotes pairs only where selected and preserves the exact total', () => {
    const lines = prices([scene, { ...scene, shotId: 'verse', pair: false }], 10000, 80000)
    expect(lines.map((l) => l.service)).toEqual(['seedance', 'muse', 'review', 'seedance'])
    expect(lines[1]?.cost).toBe(480000)
    expect(allocate(lines, 400000123456789123n).reduce((n, l) => n + BigInt(l.wei), 0n)).toBe(
      400000123456789123n,
    )
  })
  it('counts input as well as output seconds and distinguishes editing from extension', () => {
    const clip: TakeScene = {
      ...scene,
      primary: 'muse',
      pair: false,
      source: { id: crypto.randomUUID(), seconds: 6, operation: 'extend', version: 'edited' },
    }
    expect(prices([clip], 1, 80000)[0]?.cost).toBe(960000)
    expect(musePayload(clip, 'owner', 'url')).toMatchObject({
      previous_video: { video_url: 'url' },
    })
    clip.source!.operation = 'restyle'
    expect(musePayload(clip, 'owner', 'url')).toMatchObject({
      reference_videos: [{ video_url: 'url' }],
    })
    expect(() => musePayload(clip, 'owner')).toThrow()
  })
  it('rejects duplicate scenes and unsupported ranges', () => {
    expect(scenesSchema.safeParse([scene, scene]).success).toBe(false)
    expect(scenesSchema.safeParse([{ ...scene, duration: 3 }]).success).toBe(false)
    expect(scenesSchema.safeParse([{ ...scene, duration: 31 }]).success).toBe(false)
  })
  it('caps applied credit at total and preserves excess', () => {
    expect(applyBalance(100n, 200n)).toEqual({ applied: '100', due: '0' })
    expect(applyBalance(100n, 17n)).toEqual({ applied: '17', due: '83' })
  })
  it('does not run without payment or review a partial pair', () => {
    const b = order()
    b.state = 'quoted'
    expect(canRun(b, b.lines[0]!)).toBe(false)
    b.state = 'paid'
    expect(canRun(b, b.lines[2]!)).toBe(false)
    b.lines[0]!.state = b.lines[1]!.state = 'ready'
    expect(canRun(b, b.lines[2]!)).toBe(true)
    b.lines[2]!.state = 'failed'
    expect(reconcile(b)).toBe(BigInt(b.lines[2]!.wei))
    expect(b.state).toBe('complete')
  })
  it('credits failed and skipped lines exactly once', () => {
    const b = order()
    b.lines[0]!.state = 'failed'
    expect(reconcile(b)).toBe(BigInt(b.lines[0]!.wei) + BigInt(b.lines[2]!.wei))
    expect(b.lines[2]!.state).toBe('skipped')
    expect(reconcile(b)).toBe(0n)
    b.lines[1]!.state = 'failed'
    expect(reconcile(b)).toBe(BigInt(b.lines[1]!.wei))
    expect(b.state).toBe('complete')
    expect(reconcile(b)).toBe(0n)
  })
  it('never silently retries an unresolved submission', () => {
    const b = order()
    b.lines[0]!.state = 'uncertain'
    expect(reconcile(b)).toBe(0n)
    expect(canRun(b, b.lines[0]!)).toBe(false)
    expect(b.state).toBe('paid')
  })
  it('allows ties and checks motion independently in the experiment', () => {
    const body = decisionRequest('brief', ['gs://a', 'gs://b'])
    expect(body.model).toBe('gemini-decision-2')
    expect(body.questions.motion.criteria.tie).toBeTruthy()
    expect(body.input).toHaveLength(3)
  })
})
afterEach(() => vi.unstubAllGlobals())
it('uses JSON for Muse and stores an external task identifier', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'video_1' }))
  vi.stubGlobal('fetch', fetch)
  expect(await submit(scene, order().lines[1]!, 'owner')).toBe('video_1')
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toMatchObject({
    model: 'muse-video-2.0',
    duration: 6,
    ratio: '16:9',
  })
})
it.each([400, 429, 503])(
  'distinguishes refusal, rate limit and ambiguous status %s',
  async (status) => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status }))
    vi.stubGlobal('fetch', fetch)
    await expect(submit(scene, order().lines[1]!, 'owner')).rejects.toBeInstanceOf(
      status === 400 ? Rejected : status === 429 ? Throttled : Error,
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  },
)
