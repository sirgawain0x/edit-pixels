import { firestoreDocumentsRoot } from '../_firestore-rest.js'
import { getVertexAccessToken } from '../_vertex-auth.js'
import type { TakeOrder } from '../../shared/director-takes.js'

export interface Batch extends TakeOrder {
  owner: string
  retailUsdc6?: number
  slippageBps?: number
  settledAt?: number
  receipt?: string
  reservedAt?: number
  tasks: Record<
    string,
    { completedAt?: number; external?: string; lease?: number; retryAt?: number; attempts?: number }
  >
}
export interface Account {
  performance?: Partial<
    Record<
      'seedance' | 'muse',
      {
        delivered: number
        failed: number
        reviewWins: number
        reviewCount: number
        totalWaitMs: number
      }
    >
  >
  balance: string
  reservation?: { id: string; amount: string; until: number }
}
export class Conflict extends Error {}
export async function google(url: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: { Authorization: 'Bearer ' + (await getVertexAccessToken()), ...init.headers },
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) {
    if (response.status === 409 || response.status === 412) throw new Conflict()
    throw new Error('Cloud request failed ' + response.status)
  }
  return response
}
const root = () => firestoreDocumentsRoot()
export async function read<T>(key: string) {
  const res = await fetch(root() + '/' + key, {
    headers: { Authorization: 'Bearer ' + (await getVertexAccessToken()) },
    signal: AbortSignal.timeout(10000),
  })
  if (res.status === 404) return undefined
  if (!res.ok) throw new Error('Storage unavailable')
  const doc = await res.json()
  return {
    value: JSON.parse(doc.fields.payload.stringValue) as T,
    version: doc.updateTime as string,
  }
}
export const orderKey = (id: string) => 'directorOrders/' + id
export const accountKey = (owner: string) => 'directorCredits/' + owner
export function write(key: string, data: unknown, version?: string) {
  const name = root().split('/v1/')[1] + '/' + key
  return {
    update: {
      name,
      fields: {
        payload: { stringValue: JSON.stringify(data) },
        ...('state' in (data as object) ? { state: { stringValue: (data as Batch).state } } : {}),
      },
    },
    currentDocument: version ? { updateTime: version } : { exists: false },
  }
}
export async function commit(...writes: ReturnType<typeof write>[]) {
  await google(root() + ':commit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes }),
  })
}
function receiptWrites(oldReceipt: string | undefined, batch: Batch) {
  return !oldReceipt && batch.receipt
    ? [write('directorReceipts/' + batch.receipt, { order: batch.id })]
    : []
}
export async function mutate(
  id: string,
  owner: string | undefined,
  fn: (batch: Batch, account: Account) => void,
) {
  for (let i = 0; i < 5; i++) {
    const doc = await read<Batch>(orderKey(id))
    if (!doc || (owner && doc.value.owner !== owner)) throw new Error('Order unavailable')
    const key = accountKey(doc.value.owner)
    const wallet = await read<Account>(key)
    const account = wallet?.value ?? { balance: '0' }
    const before = JSON.stringify(account)
    const oldReceipt = doc.value.receipt
    fn(doc.value, account)
    try {
      await commit(
        write(orderKey(id), doc.value, doc.version),
        ...receiptWrites(oldReceipt, doc.value),
        ...(before === JSON.stringify(account) ? [] : [write(key, account, wallet?.version)]),
      )
      return doc.value
    } catch (error) {
      if (!(error instanceof Conflict)) throw error
    }
  }
  throw new Conflict()
}
export async function pending() {
  const response = await google(root() + ':runQuery', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'directorOrders' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'state' },
            op: 'EQUAL',
            value: { stringValue: 'paid' },
          },
        },
      },
    }),
  })
  const rows = (await response.json()) as {
    document?: { fields: { payload: { stringValue: string } } }
  }[]
  return rows.flatMap((r) =>
    r.document ? [JSON.parse(r.document.fields.payload.stringValue) as Batch] : [],
  )
}
