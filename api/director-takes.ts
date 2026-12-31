import { isSeedanceGenerateEnabled } from './_seedance-pricing.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { authorizePixelsGeneratePost } from './_pixels-generate-api-auth.js'
import { checkPixelsRateLimits } from './_rate-limit.js'
import { quoteCrtvaiForUsdc6, validateSettlementAgainstQuote } from './_metoken-curve-quote.js'
import { verifyDirectorPayment, getDirectorTreasury } from './director-billing.js'
import { claimPaymentTxLogForPurpose } from './_payment-ledger.js'
import {
  accountKey,
  orderKey,
  mutate,
  read,
  commit,
  write,
  type Account,
  type Batch,
} from './_takes/store.js'
import { scenesSchema, prices, allocate, applyBalance } from './_takes/order.js'
import { beginUpload, mediaLink, outputName, serve, validateSource } from './_takes/media.js'
import { recommend } from './_takes/providers.js'
import { dispatch } from './_takes/worker.js'

const response = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
function visible({ owner: _owner, tasks: _tasks, receipt: _receipt, ...order }: Batch) {
  return order
}
function hasTakeRuntimeEnv() {
  return Boolean(
    process.env.TAKES_ORIGIN &&
    process.env.TAKES_TASK_IDENTITY &&
    process.env.TAKES_REGION &&
    process.env.MUSE_API_KEY &&
    process.env.TAKES_WORKER_URL &&
    process.env.TAKES_BUCKET &&
    process.env.TAKES_GEMINI_MODEL,
  )
}
function isEligibleLocation(request: Request) {
  const country = request.headers.get('x-vercel-ip-country')
  const region = request.headers.get('x-vercel-ip-country-region') ?? ''
  return country === 'US' && /^[A-Z]{2}$/.test(region) && !['TX', 'IL'].includes(region)
}
function eligible(owner: string, request: Request) {
  const invited = process.env.TAKES_PILOT_SIGNERS?.toLowerCase().split(',') ?? []
  return (
    process.env.TAKES_ENABLED === '1' &&
    Boolean(process.env.VERCEL) &&
    isEligibleLocation(request) &&
    invited.includes(owner) &&
    hasTakeRuntimeEnv()
  )
}
async function handleMediaRequest(request: Request) {
  const token = z.uuid().safeParse(new URL(request.url).searchParams.get('media'))
  return token.success ? serve(token.data, request) : new Response(null, { status: 404 })
}
export function GET(request: Request) {
  return handleMediaRequest(request)
}
export function HEAD(request: Request) {
  return handleMediaRequest(request)
}

type Body = Record<string, unknown>
async function orderAction(body: Body, owner: string) {
  const { action } = body
  const id = z.uuid().parse(body.id)
  const existing = (await read<Batch>(orderKey(id)))?.value
  if (!existing || existing.owner !== owner) return response({ error: 'Order not found' }, 404)
  if (action === 'status') return status(existing)
  if (existing.state === 'paid' || existing.state === 'complete' || existing.state === 'credited')
    return response(visible(existing))
  if (existing.state !== 'reserved') return response({ error: 'Reserve quote first' }, 409)

  return settle(existing, owner, body)
}
async function settle(existing: Batch, owner: string, body: Body) {
  const id = existing.id
  let receipt: string | undefined
  if (BigInt(existing.due) > 0n) {
    const txHash = z
      .string()
      .regex(/^0x[a-fA-F0-9]{64}$/)
      .parse(body.txHash)
    const from = z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/)
      .parse(body.payerAddress ?? owner)
    const check = await verifyDirectorPayment({
      txHash,
      from,
      minAmountWei: BigInt(existing.due),
      verifiedSignerAddress: owner,
      includeMinedAt: true,
    })
    if (
      !check.ok ||
      !check.blockTimestampMs ||
      check.blockTimestampMs < existing.created - 60000 ||
      check.blockTimestampMs > existing.expires + 120000
    )
      return response({ error: 'Payment needs reconciliation. Do not pay again.' }, 402)
    if (check.amountWei !== BigInt(existing.due))
      return response({ error: 'Transfer must match the quoted balance' }, 402)
    const claim = await claimPaymentTxLogForPurpose(txHash, check.logIndex, {
      wallet: owner,
      purpose: 'director-takes:' + id,
    })
    if (!claim.ok) return response({ error: claim.reason }, 402)
    receipt = txHash + ':' + check.logIndex
  }

  return commitSettlement(id, owner, receipt)
}
function isSettled(state: Batch['state']) {
  return state === 'paid' || state === 'complete' || state === 'credited'
}
function applySettlement(b: Batch, a: Account, id: string, receipt?: string) {
  if (isSettled(b.state)) return
  if (b.state !== 'reserved' || (!receipt && Date.now() > b.expires))
    throw new Error('Reservation expired')
  if (a.reservation?.id !== id || BigInt(a.balance) < BigInt(b.applied)) {
    // A delayed transfer arrived after a new checkout acquired the balance.
    // Restore the actual transfer only. The old reservation was never debited.
    if (!receipt) throw new Error('Reservation expired')
    b.receipt = receipt
    b.state = 'credited'
    a.balance = String(BigInt(a.balance) + BigInt(b.due))
    return
  }
  a.balance = String(BigInt(a.balance) - BigInt(b.applied))
  delete a.reservation
  b.settledAt = Date.now()
  b.receipt = receipt
  b.state = 'paid'
}
async function commitSettlement(id: string, owner: string, receipt?: string) {
  const paid = await mutate(id, owner, (b, a) => applySettlement(b, a, id, receipt))
  if (paid.state === 'paid')
    await dispatch(paid).catch(() => console.warn('Pending task dispatch', id))
  return response(visible(paid))
}

function applyReservation(b: Batch, a: Account, id: string) {
  if (b.state !== 'quoted' || b.expires <= Date.now() + 15000) throw new Error('Stale quote')
  const otherPending = a.reservation && a.reservation.id !== id && a.reservation.until > Date.now()
  if (otherPending) throw new Error('Another checkout pending')
  const total = BigInt(b.due) + BigInt(b.applied)
  if (applyBalance(total, BigInt(a.balance)).applied !== b.applied) throw new Error('Refresh quote')
  b.state = 'reserved'
  b.reservedAt = Date.now()
  a.reservation = { id, amount: b.applied, until: b.expires + 600000 }
}
function isReservableQuote(
  quote: Batch | undefined,
  owner: string,
): quote is Batch & { retailUsdc6: number } {
  return Boolean(quote && quote.owner === owner && quote.retailUsdc6 && quote.state === 'quoted')
}
function hasTreasuryMatch(quote: Batch, body: Body) {
  if (BigInt(quote.due) <= 0n) return true
  const treasury = getDirectorTreasury()?.toLowerCase()
  return Boolean(treasury && body.treasury === treasury)
}
async function reserve(body: Body, owner: string) {
  const id = z.uuid().parse(body.id)
  const quote = (await read<Batch>(orderKey(id)))?.value
  if (!isReservableQuote(quote, owner)) return response({ error: 'Refresh your quote' }, 409)
  if (!hasTreasuryMatch(quote, body))
    return response({ error: 'Treasury configuration mismatch' }, 409)
  await validateSettlementAgainstQuote({
    estimatedUsdc6: quote.retailUsdc6,
    minCrtvaiWei: BigInt(quote.applied) + BigInt(quote.due),
    expiresAtMs: quote.expires,
    slippageBps: quote.slippageBps ?? 0,
  })

  const order = await mutate(id, owner, (b, a) => applyReservation(b, a, id))
  return response(visible(order))
}

async function offer(body: Body, owner: string) {
  const { action } = body
  const scenes = scenesSchema.parse(body.scenes)
  const seedConfigured =
    isSeedanceGenerateEnabled() &&
    process.env.TAKES_SEED_HOSTS &&
    (process.env.HIGGSFIELD_CREDENTIALS ||
      (process.env.HIGGSFIELD_KEY_ID && process.env.HIGGSFIELD_KEY_SECRET))
  if (!seedConfigured && scenes.some((s) => s.pair || s.primary === 'seedance'))
    return response({ error: 'Seedance unavailable. Choose Muse only.' }, 409)
  const amount = z.coerce.number().int().positive().max(1000000000)
  if (action === 'suggest') {
    const stats = await read<Account>(accountKey(owner))
    const options = prices(
      scenes.map((s) => ({ ...s, pair: true })),
      amount.parse(process.env.TAKES_REVIEW_USDC6),
      amount.parse(process.env.TAKES_MUSE_USDC6),
    )
    return response(
      await recommend(scenes, {
        recentPerformance: stats?.value.performance,
        pricesInMillionthsOfUsd: options,
      }),
    )
  }
  if (action !== 'quote') return response({ error: 'Invalid action' }, 400)

  return createQuote(body, owner, scenes, amount)
}
async function createQuote(
  body: Body,
  owner: string,
  scenes: z.infer<typeof scenesSchema>,
  amount: z.ZodType<number>,
) {
  if (scenes.some((s) => s.source)) {
    if (scenes.length !== 1 || !scenes[0]?.source)
      return response({ error: 'Choose one clip' }, 400)
    const s = scenes[0]
    await validateSource(owner, s.source!.id, s.source!.seconds, s.ratio)
  }
  const items = prices(
    scenes,
    amount.parse(process.env.TAKES_REVIEW_USDC6),
    amount.parse(process.env.TAKES_MUSE_USDC6),
  )
  const cost = items.reduce((n, x) => n + x.cost, 0)
  if (cost > amount.parse(process.env.TAKES_MAX_USDC6))
    return response({ error: 'Batch exceeds pilot spending limit' }, 400)
  const id = randomUUID()
  const quote = await quoteCrtvaiForUsdc6(cost, { quoteId: id })
  const account = await read<Account>(accountKey(owner))
  const order: Batch = {
    id,
    owner,
    retailUsdc6: cost,
    slippageBps: quote.slippageBps,
    projectId: z.string().min(1).max(128).parse(body.projectId),
    state: 'quoted',
    scenes,
    created: Date.now(),
    expires: quote.expiresAtMs,
    lines: allocate(items, quote.minCrtvaiWei),
    tasks: {},
    ...applyBalance(quote.minCrtvaiWei, BigInt(account?.value.balance ?? '0')),
  }
  await commit(write(orderKey(id), order))
  return response(visible(order))
}
export async function POST(request: Request) {
  const result = await authorizePixelsGeneratePost(request)
  if (!result.ok) return result.response
  const { auth, body } = result
  const owner = auth.signer.toLowerCase()
  const { action } = body
  const limited = await checkPixelsRateLimits(request, 'quote', { ip: false, identity: owner })
  if (limited) return limited
  try {
    if (action === 'status' || action === 'confirm') return await orderAction(body, owner)
    if (action === 'cancel') {
      const id = z.uuid().parse(body.id)
      await mutate(id, owner, (b, a) => {
        if (b.state !== 'reserved' || a.reservation?.id !== id) throw new Error('Not reserved')
        delete a.reservation
        b.state = 'quoted'
      })
      return response({ ok: true })
    }
    if (!eligible(owner, request))
      return response({ error: 'Muse pilot unavailable for this account or region' }, 403)
    if (action === 'upload' && body.approved === true) {
      const size = z.number().int().positive().max(100000000).parse(body.bytes)
      return response(await beginUpload(owner, size, new URL(request.url).origin))
    }

    if (action === 'reserve') return await reserve(body, owner)
    return await offer(body, owner)
  } catch (error) {
    if (error instanceof z.ZodError)
      return response({ error: 'Check clip settings and pilot configuration' }, 400)
    return response(
      { error: 'Could not complete request. Check order status before paying again.' },
      409,
    )
  }
}

async function status(existing: Batch) {
  const id = existing.id
  const links: Record<string, string> = {}
  if (existing.state === 'complete')
    for (const line of existing.lines) {
      if (line.state === 'ready' && line.service !== 'review')
        links[line.id] = await mediaLink(outputName(id, line.id))
    }
  return response({ order: visible(existing), links })
}
