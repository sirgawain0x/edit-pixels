import { recordPerformance } from './metrics.js'
import { createHash } from 'node:crypto'
import { getVertexProject } from '../_vertex-auth.js'
import { getRedis } from '../_redis-client.js'
import { canRun, reconcile } from './order.js'
import { clean, inputName } from './media.js'
import { Conflict, google, mutate, pending, type Batch } from './store.js'
import { poll, submit, review, Rejected, Throttled } from './providers.js'

async function enqueueTask(order: Batch, line: Batch['lines'][number], now: number) {
  const parent =
    'projects/' +
    getVertexProject() +
    '/locations/' +
    process.env.TAKES_REGION +
    '/queues/takes-' +
    line.service
  const name =
    parent +
    '/tasks/' +
    createHash('sha256')
      .update(order.id + line.id + Math.floor(now / 15000))
      .digest('hex')
  const audience = process.env.TAKES_WORKER_URL
  const task = {
    name,
    httpRequest: {
      httpMethod: 'POST',
      url: audience + '/work',
      headers: { 'Content-Type': 'application/json' },
      oidcToken: { serviceAccountEmail: process.env.TAKES_TASK_IDENTITY, audience },
      body: Buffer.from(JSON.stringify({ id: order.id, lineId: line.id })).toString('base64'),
    },
  }
  try {
    await google('https://cloudtasks.googleapis.com/v2/' + parent + '/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task }),
    })
  } catch (error) {
    if (error instanceof Conflict) return
    throw error
  }
}

export async function dispatch(order: Batch) {
  const now = Date.now()
  const jobs = order.lines.filter((line) => {
    const task = order.tasks[line.id]
    return canRun(order, line) && (!task || Math.max(task.lease ?? 0, task.retryAt ?? 0) <= now)
  })
  await Promise.all(jobs.map((line) => enqueueTask(order, line, now)))
}

function resetOverdueLine(b: Batch, line: Batch['lines'][number], now: number) {
  const task = (b.tasks[line.id] ??= {})
  if (line.service !== 'review') {
    line.state = 'uncertain'
    return true
  }
  task.lease = 0
  task.attempts = (task.attempts ?? 0) + 1
  if (task.attempts >= 5) {
    line.state = 'failed'
  } else {
    line.state = 'waiting'
    task.retryAt = now + Math.min(300000, 10000 * 2 ** task.attempts)
  }
  return false
}

export async function sweep() {
  const now = Date.now()
  for (const order of await pending()) {
    const overdue = order.lines.filter(
      (x) => x.state === 'submitting' && (order.tasks[x.id]?.lease ?? 0) < now,
    )
    if (overdue.length) {
      const quarantined: string[] = []
      await mutate(order.id, undefined, (b, account) => {
        for (const line of b.lines) {
          if (line.state === 'submitting' && (b.tasks[line.id]?.lease ?? 0) < now) {
            if (resetOverdueLine(b, line, now)) quarantined.push(line.id)
          }
        }
        account.balance = String(BigInt(account.balance) + reconcile(b))
        recordPerformance(b, account, now)
      })
      if (quarantined.length) console.error('Reconcile submission', order.id, quarantined)
    }
    await dispatch(order).catch(() => console.warn('Queue pending', order.id))
  }
}

type RedisHandle = NonNullable<Awaited<ReturnType<typeof getRedis>>>

function serviceLimit(service: Batch['lines'][number]['service']) {
  const fallback = service === 'muse' ? 8 : 30
  const raw = service === 'muse' ? process.env.TAKES_MUSE_RPM : process.env.TAKES_OTHER_RPM
  return Number(raw || fallback)
}

async function incrementWindowCounter(redis: RedisHandle, key: string, limit: number) {
  const count = await redis.incr(key)
  if (count === 1) await redis.expire(key, 120)
  return count <= limit
}

async function capacity(order: Batch, line: Batch['lines'][number], now: number) {
  const redis = await getRedis().catch(() => null)
  if (!redis) throw new Error('Limiter unavailable')
  const key = 'takes:budget:' + line.service + ':' + Math.floor(now / 60000)
  const accountLimit = Number(process.env.TAKES_ACCOUNT_RPM || 6)
  if (!(await incrementWindowCounter(redis, key + ':' + order.owner, accountLimit))) {
    throw new Throttled('60')
  }
  const withinGlobal = await incrementWindowCounter(redis, key, serviceLimit(line.service))
  const paused = await redis.get('takes:pause:' + line.service)
  if (!withinGlobal || paused) throw new Throttled('60')
  return redis
}
async function execute(order: Batch, lineId: string, redis: Awaited<ReturnType<typeof capacity>>) {
  const id = order.id
  const task = order.tasks[lineId]!
  const line = order.lines.find((x) => x.id === lineId)!
  const scene = order.scenes.find((x) => x.shotId === line.shotId)!
  try {
    if (line.service === 'review') {
      Object.assign(line, await review(order, line, scene))
      line.state = 'ready'
    } else if (task.external) {
      if (await poll(id, line, task.external)) line.state = 'ready'
    } else {
      task.external = await submit(scene, line, order.owner)
      line.state = 'running'
    }
    task.retryAt = Date.now() + 15000
  } catch (error) {
    await onFailure(error, task, line, redis)
  }
}
async function onFailure(
  error: unknown,
  task: Batch['tasks'][string],
  line: Batch['lines'][number],
  redis: Awaited<ReturnType<typeof capacity>>,
) {
  if (error instanceof Throttled) {
    const delay = Math.max(60, Number(error.message) || 60)
    await redis.set('takes:pause:' + line.service, '1', { ex: Math.ceil(delay) }).catch(() => {})
    line.state = task.external ? 'running' : 'waiting'
    task.retryAt = Date.now() + delay * 1000
  } else if (error instanceof Rejected || line.service === 'review') line.state = 'failed'
  else if (!task.external) line.state = 'uncertain'
  else {
    task.attempts = (task.attempts ?? 0) + 1
    task.retryAt = Date.now() + Math.min(300000, 10000 * 2 ** task.attempts)
    if (task.attempts >= 10) line.state = 'uncertain'
  }
}
export async function work(id: string, lineId: string) {
  const now = Date.now()
  const lease = now + 180000
  const order = await mutate(id, undefined, (b) => {
    const line = b.lines.find((x) => x.id === lineId)
    const task = b.tasks[lineId] ?? {}
    if (!line || !canRun(b, line) || Math.max(task.lease ?? 0, task.retryAt ?? 0) > now)
      throw new Error('stale task')
    b.tasks[lineId] = { ...task, lease }
    if (line.state === 'waiting') line.state = 'submitting'
  })
  const task = order.tasks[lineId]!
  const line = order.lines.find((x) => x.id === lineId)!
  const scene = order.scenes.find((x) => x.shotId === line.shotId)!

  const redis = await capacity(order, line, now).catch(() => null)
  if (!redis) {
    await mutate(id, undefined, (b) => {
      if (b.tasks[lineId]?.lease !== lease) return
      const current = b.lines.find((l) => l.id === lineId)!
      current.state = task.external ? 'running' : 'waiting'
      b.tasks[lineId] = { ...task, lease: 0, retryAt: now + 60000 }
    })
    return
  }

  await execute(order, lineId, redis)
  if (line.state === 'uncertain') console.error('Reconcile provider status', id, lineId)
  const updated = await mutate(id, undefined, (b, account) => {
    if (b.tasks[lineId]?.lease !== lease || b.state !== 'paid') throw new Error('Lease changed')
    Object.assign(
      b.lines.find((x) => x.id === lineId)!,
      line,
    )
    b.tasks[lineId] = {
      ...task,
      lease: 0,
      completedAt: line.state === 'ready' ? Date.now() : undefined,
    }
    account.balance = String(BigInt(account.balance) + reconcile(b))
    recordPerformance(b, account, Date.now())
  })
  if (scene.source && ['ready', 'failed'].includes(line.state))
    await clean(inputName(order.owner, scene.source.id)).catch(() =>
      console.warn('Input cleanup pending', id),
    )
  await dispatch(updated).catch(() => {})
}
