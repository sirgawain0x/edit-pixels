import { z } from 'zod'
import type { TakeOrder, TakeScene, TakeLine } from '../../shared/director-takes.js'
import { quoteSeedanceUsdc6 } from '../_seedance-pricing.js'

export const scenesSchema = z
  .array(
    z
      .object({
        shotId: z.string().trim().min(1).max(128),
        prompt: z.string().trim().min(1).max(2000),
        duration: z.number().int().min(4).max(30),
        startSeconds: z.number().nonnegative().optional(),
        endSeconds: z.number().positive().optional(),
        ratio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']),
        primary: z.enum(['seedance', 'muse']),
        pair: z.boolean(),
        source: z
          .object({
            id: z.uuid(),
            operation: z.enum(['extend', 'restyle']),
            version: z.enum(['original', 'edited']),
            seconds: z.number().min(4).max(30),
          })
          .optional(),
      })
      .refine(
        (s) =>
          s.startSeconds === undefined ||
          s.endSeconds === undefined ||
          s.endSeconds > s.startSeconds,
      )
      .refine((s) => !s.source || (!s.pair && s.primary === 'muse')),
  )
  .min(1)
  .max(30)
  .refine((s) => new Set(s.map((x) => x.shotId)).size === s.length)

export function prices(scenes: TakeScene[], reviewUsdc6: number, museUsdc6: number) {
  return scenes.flatMap((s, i) => {
    const services: TakeLine['service'][] = s.pair ? ['seedance', 'muse', 'review'] : [s.primary]
    return services.map((service) => ({
      id: i + '-' + service,
      shotId: s.shotId,
      service,
      cost:
        service === 'review'
          ? reviewUsdc6
          : service === 'muse'
            ? Math.ceil((s.duration + (s.source?.seconds ?? 0)) * museUsdc6)
            : quoteSeedanceUsdc6({ duration: s.duration, resolution: '720p' }),
    }))
  })
}

// Allocate the single curve quote proportionally, including the last wei.
export function allocate(items: ReturnType<typeof prices>, total: bigint): TakeLine[] {
  const sum = BigInt(items.reduce((n, x) => n + x.cost, 0))
  let remaining = total
  return items.map(({ cost, ...item }, i) => {
    const amount = i === items.length - 1 ? remaining : (total * BigInt(cost)) / sum
    remaining -= amount
    return { ...item, wei: String(amount), state: 'waiting' }
  })
}
export function applyBalance(total: bigint, balance: bigint) {
  const applied = balance < total ? balance : total
  return { applied: String(applied), due: String(total - applied) }
}
export function terminal(line: TakeLine) {
  return ['ready', 'failed', 'skipped'].includes(line.state)
}
export function canRun(order: TakeOrder, line: TakeLine) {
  return (
    order.state === 'paid' &&
    (line.state === 'running' || line.state === 'waiting') &&
    (line.service !== 'review' ||
      order.lines
        .filter((l) => l.shotId === line.shotId && l.service !== 'review')
        .every((l) => l.state === 'ready'))
  )
}
export function reconcile(order: TakeOrder) {
  if (order.state !== 'paid') return 0n
  let credit = 0n
  for (const line of order.lines) {
    if (
      line.service === 'review' &&
      line.state === 'waiting' &&
      order.lines.some((l) => l.shotId === line.shotId && l.state === 'failed')
    )
      line.state = 'skipped'
    if (!line.credited && (line.state === 'failed' || line.state === 'skipped')) {
      credit += BigInt(line.wei)
      line.credited = true
    }
  }
  if (order.lines.every(terminal)) order.state = 'complete'
  return credit
}
