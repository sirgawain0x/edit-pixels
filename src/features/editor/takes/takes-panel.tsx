import { useEffect, useRef, useState } from 'react'
import { formatUnits } from 'viem'
import { toast } from 'sonner'
import { useSmartWalletOps } from '@/hooks/use-smart-wallet-ops'
import type { VideoItem } from '@/types/timeline'
import type { TakeOrder, TakeScene, Suggestion } from '@/types/director-takes'
import { useGenerativeAuth } from '../deps/generative'
import { useMediaLibraryStore } from '../deps/media-library'
import {
  buildDirectorPaymentOp,
  getDirectorTreasuryAddress,
} from '../director/build-director-payment'
import { postSeedanceApi, type DirectorStoryboardShotPayload } from '../seedance/seedance-client'
import { assemble, swap, placeClipResult } from './placement'
import { prepare } from './prepare'

const amount = (wei: string) => formatUnits(BigInt(wei), 18)
const message = (e: unknown) => (e instanceof Error ? e.message : 'Request failed')
const button = 'rounded-md border border-border px-2 py-1 hover:bg-secondary disabled:opacity-50'
type Preview = Awaited<ReturnType<typeof prepare>> & { url: string }
type Pending = {
  id: string
  txHash?: string
  callId?: string
  place: boolean
  state: 'paying' | 'confirm' | 'paid' | 'done'
}
function restore(key: string): Pending | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

export function ClipTakes({ clip }: { clip: VideoItem }) {
  return (
    <div className="space-y-2 p-2 text-xs">
      {clip.directorTake && (
        <div className="flex gap-2">
          {(['seedance', 'muse'] as const).map(
            (p) =>
              clip.directorTake?.media[p] && (
                <button
                  key={p}
                  className={button}
                  disabled={clip.directorTake.active === p}
                  onClick={() => void swap(clip, p).catch((e) => toast.error(message(e)))}
                >
                  {clip.directorTake.active === p ? '✓ ' : ''}
                  {p}
                </button>
              ),
          )}
        </div>
      )}
      <TakesPanel key={clip.id} clip={clip} />
    </div>
  )
}

export function TakesPanel({
  shots,
  clip,
  place = true,
  storyboardId,
}: {
  shots?: DirectorStoryboardShotPayload[]
  clip?: VideoItem
  place?: boolean
  storyboardId?: string
}) {
  const auth = useGenerativeAuth()
  const project = useMediaLibraryStore((s) => s.currentProjectId)
  if (!project || !auth) return <p className="text-xs">Sign in to use Muse.</p>
  const storageKey = [
    'pixels-takes',
    auth.signerAddress,
    project,
    clip?.id ?? storyboardId ?? 'board',
  ].join(':')
  return (
    <Workspace
      key={
        storageKey +
        JSON.stringify(
          shots ?? [clip?.mediaId, clip?.sourceStart, clip?.sourceEnd, clip?.durationInFrames],
        )
      }
      {...{ storageKey, auth, project, shots, clip, place }}
    />
  )
}

function Workspace({
  storageKey,
  auth,
  project,
  shots,
  clip,
  place,
}: {
  storageKey: string
  auth: NonNullable<ReturnType<typeof useGenerativeAuth>>
  project: string
  shots?: DirectorStoryboardShotPayload[]
  clip?: VideoItem
  place: boolean
}) {
  const { sendOps, ready } = useSmartWalletOps()
  const [scenes, setScenes] = useState<TakeScene[]>(
    () =>
      shots?.map((s) => ({
        shotId: s.shotId,
        prompt: s.prompt,
        ratio: s.aspectRatio || '16:9',
        duration: Math.max(4, Math.min(30, Math.ceil(s.duration ?? 5))),
        startSeconds: s.startSeconds,
        endSeconds: s.endSeconds,
        primary: 'seedance',
        pair: false,
      })) ?? [],
  )
  const [advice, setAdvice] = useState<Suggestion[]>([])
  const [preview, setPreview] = useState<Preview>()
  const [operation, setOperation] = useState<'extend' | 'restyle'>('extend')
  const [prompt, setPrompt] = useState('')
  const [order, setOrder] = useState<TakeOrder>()
  const [links, setLinks] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(() => restore(storageKey))
  const [recoveryHash, setRecoveryHash] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const api = <T,>(action: string, data: Record<string, unknown> = {}) =>
    postSeedanceApi<T>('/api/director-takes', auth, { action, ...data }, 'Director takes')
  function save(value: Pending | null) {
    if (value) localStorage.setItem(storageKey, JSON.stringify(value))
    else localStorage.removeItem(storageKey)
    setPending(value)
  }
  async function run(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setError('')
    setBusy(true)
    try {
      await action()
    } catch (e) {
      setError(message(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url)
    },
    [preview],
  )
  async function suggest() {
    const result = await api<Suggestion[]>('suggest', { scenes })
    setAdvice(result)
    setScenes(scenes.map((s, i) => ({ ...s, primary: result[i]!.primary, pair: result[i]!.pair })))
  }
  async function quote() {
    let inputs = scenes
    if (clip && preview) {
      const { url, id } = await api<{ url: string; id: string }>('upload', {
        approved: true,
        bytes: preview.blob.size,
      })
      const uploaded = await fetch(url, {
        method: 'PUT',
        body: preview.blob,
        headers: { 'Content-Type': 'video/mp4' },
      })
      if (!uploaded.ok) throw new Error('Upload failed. No payment was requested.')
      inputs = [
        {
          shotId: clip.id,
          primary: 'muse',
          pair: false,
          ratio: preview.ratio,
          duration: Math.ceil(preview.seconds),
          prompt,
          source: { operation, version: preview.version, id, seconds: preview.seconds },
        },
      ]
    }
    setOrder(await api<TakeOrder>('quote', { projectId: project, scenes: inputs }))
  }
  async function confirm(p: Pending) {
    const accepted = await api<TakeOrder>('confirm', { id: p.id, txHash: p.txHash })
    save({ ...p, state: accepted.state === 'credited' ? 'done' : 'paid' })
    setOrder(accepted)
  }
  async function approve() {
    if (!order || restore(storageKey)) return
    const reserved = await api<TakeOrder>('reserve', {
      id: order.id,
      treasury: getDirectorTreasuryAddress()?.toLowerCase(),
    })
    if (reserved.due !== order.due || reserved.id !== order.id)
      throw new Error('Refresh the quote.')
    const record: Pending = { id: order.id, state: 'paying', place: !clip && place }
    save(record)
    if (BigInt(order.due) > 0n) {
      const result = await sendOps([buildDirectorPaymentOp(BigInt(order.due))], {
        onSubmitted: ({ callId }) => {
          record.callId = callId
          save({ ...record })
        },
      })
      record.txHash = result.txHash
    }
    record.state = 'confirm'
    save({ ...record })
    await confirm(record)
  }
  async function refresh(p: Pending) {
    const result = await api<{ order: TakeOrder; links: Record<string, string> }>('status', {
      id: p.id,
    })
    if (result.order.projectId !== project)
      throw new Error('This order belongs to another project.')
    setOrder(result.order)
    setLinks(result.links)
    if (result.order.state === 'credited' && p.state !== 'done') save({ ...p, state: 'done' })
    if (result.order.state === 'paid' && p.state !== 'paid') save({ ...p, state: 'paid' })
    if (result.order.state === 'complete' && p.state !== 'done') {
      await assemble(result.order, result.links, p.place)
      save({ ...p, state: 'done' })
      toast.success(p.place ? 'Rough cut placed on timeline' : 'Takes imported into your library')
    }
  }
  const poll = useRef(() => {})
  useEffect(() => {
    poll.current = () => {
      if (pending) void run(() => refresh(pending))
    }
  })
  useEffect(() => {
    if (!pending || (pending.state !== 'paid' && pending.state !== 'done')) return
    poll.current()
    if (pending.state === 'done') return
    const timer = setInterval(() => poll.current(), 20000)
    return () => clearInterval(timer)
  }, [pending])
  const field = 'w-full rounded border bg-background p-1'
  return (
    <details
      className="my-2 rounded-lg border border-primary/40 p-2 text-xs"
      open={pending ? true : undefined}
    >
      <summary className="cursor-pointer font-medium text-primary">
        {clip ? 'Muse · Extend or restyle' : 'Director · Compare takes'}
      </summary>
      <fieldset disabled={busy} className="mt-2 min-w-0 space-y-2">
        {!pending &&
          !order &&
          (clip ? (
            <>
              <textarea
                className={field}
                value={prompt}
                placeholder="Describe the next shot or new style"
                onChange={(e) => setPrompt(e.target.value)}
              />
              <select
                className={field}
                value={operation}
                onChange={(e) => setOperation(e.target.value === 'extend' ? 'extend' : 'restyle')}
              >
                <option value="extend">Extend</option>
                <option value="restyle">Restyle</option>
              </select>
              <div className="flex flex-wrap gap-1">
                {(['original', 'edited'] as const).map((version) => (
                  <button
                    key={version}
                    className={button}
                    onClick={() =>
                      void run(async () => {
                        setPreview(undefined)
                        const result = await prepare(clip, version)
                        setPreview({ ...result, url: URL.createObjectURL(result.blob) })
                      })
                    }
                  >
                    Preview {version}
                  </button>
                ))}
              </div>
              {preview && (
                <>
                  <video className="w-full" src={preview.url} controls muted />
                  <p>
                    {preview.version} · source starts at {preview.start.toFixed(2)}s ·{' '}
                    {preview.seconds.toFixed(2)}s in · {Math.ceil(preview.seconds)}s out · silent
                    MP4
                  </p>
                  <p>
                    Approve this exact preview for upload to private storage. After payment, Meta
                    receives it and keeps generated videos for 30 days. Upload only footage you have
                    permission to share.
                  </p>
                  <button
                    className={button}
                    disabled={!prompt.trim()}
                    onClick={() => void run(quote)}
                  >
                    Approve upload and get quote
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <button className={button} onClick={() => void run(suggest)}>
                Ask Gemini to recommend takes
              </button>
              {scenes.map((s, i) => (
                <div key={s.shotId} className="space-y-1 border-t pt-1">
                  <p className="truncate">
                    {s.shotId} · {s.duration}s · {s.prompt}
                  </p>
                  <select
                    aria-label={'Primary model for ' + s.shotId}
                    className={field}
                    value={s.primary}
                    onChange={(e) =>
                      setScenes(
                        scenes.map((x, j) =>
                          i === j
                            ? { ...x, primary: e.target.value === 'muse' ? 'muse' : 'seedance' }
                            : x,
                        ),
                      )
                    }
                  >
                    <option value="seedance">Seedance</option>
                    <option value="muse">Muse Video 2</option>
                  </select>
                  <label>
                    <input
                      type="checkbox"
                      checked={s.pair}
                      onChange={() =>
                        setScenes(scenes.map((x, j) => (j === i ? { ...x, pair: !x.pair } : x)))
                      }
                    />{' '}
                    Compare both with Gemini
                  </label>
                  {advice[i] && <p className="text-muted-foreground">{advice[i]?.reason}</p>}
                </div>
              ))}
              <button className={button} onClick={() => void run(quote)}>
                Get itemized quote
              </button>
            </>
          ))}
        {order?.state === 'credited' && (
          <p role="status">
            Payment arrived after the credit reservation changed. Your transfer was credited to your
            account. No renders were ordered.
          </p>
        )}
        {order && order.state !== 'credited' && (
          <div className="space-y-2 break-words">
            {!pending && (
              <p>
                {clip
                  ? 'Output will go to your media library.'
                  : 'Gemini reviews paired videos. You can swap takes later.'}{' '}
                {order.lines.some((l) => l.service === 'muse')
                  ? 'Muse uses Meta cloud processing.'
                  : ''}
              </p>
            )}
            {order.lines.map((l) => (
              <div key={l.id} className="border-t pt-1">
                <div>
                  {l.shotId} · {l.service === 'review' ? 'Gemini review' : l.service}
                </div>
                <div>
                  {amount(l.wei)} CRTVAI {pending && (l.credited ? '· credited' : l.state)}
                </div>
                {l.state === 'uncertain' && (
                  <p role="alert">Provider confirmation pending. Do not pay again.</p>
                )}
                {l.state === 'failed' && <p>Check this scene before export.</p>}
                {l.reason && (
                  <p>
                    {l.winner} · {l.reason}
                  </p>
                )}
                {links[l.id] && (
                  <video className="w-full" controls muted preload="none" src={links[l.id]} />
                )}
              </div>
            ))}
            {clip && pending?.state === 'done' && order.lines.some((l) => l.state === 'ready') && (
              <button
                className={button}
                onClick={() => void run(() => placeClipResult(order, clip))}
              >
                Place silent result on a new track
              </button>
            )}
            <p>Credits applied · {amount(order.applied)} CRTVAI</p>
            <strong>
              {['paid', 'complete'].includes(order.state) ? 'Paid' : 'Due'} · {amount(order.due)}{' '}
              CRTVAI
            </strong>
            {!pending && (
              <div className="flex flex-wrap gap-1">
                <button className={button} onClick={() => setOrder(undefined)}>
                  Edit
                </button>
                <button
                  className={button}
                  disabled={!ready && BigInt(order.due) > 0n}
                  onClick={() => void run(approve)}
                >
                  Approve and render
                </button>
              </div>
            )}
          </div>
        )}
        {pending?.state === 'paying' && (
          <div className="space-y-1 break-all">
            <p>
              Check your wallet for order {pending.id}. {pending.callId}
            </p>
            <input
              className={field}
              value={recoveryHash}
              placeholder="Existing payment transaction hash"
              onChange={(e) => setRecoveryHash(e.target.value)}
            />
            <button
              className={button}
              disabled={!/^0x[0-9a-fA-F]{64}$/.test(recoveryHash)}
              onClick={() => void run(() => confirm({ ...pending, txHash: recoveryHash }))}
            >
              Verify existing payment
            </button>
            {!pending.callId && (
              <button
                className={button}
                onClick={() =>
                  void run(async () => {
                    if (
                      !window.confirm(
                        'Only cancel if your wallet did not send a payment. Continue?',
                      )
                    )
                      return
                    await api('cancel', { id: pending.id })
                    save(null)
                    setOrder(undefined)
                  })
                }
              >
                Cancel unpaid checkout
              </button>
            )}
          </div>
        )}
        {pending?.state === 'confirm' && (
          <button className={button} onClick={() => void run(() => confirm(pending))}>
            Retry confirmation without paying again
          </button>
        )}
        {pending?.state === 'paid' && order?.state === 'complete' && pending.place && (
          <button className={button} onClick={() => save({ ...pending, place: false })}>
            Import to library only
          </button>
        )}
        {pending && (
          <button className={button} onClick={() => void run(() => refresh(pending))}>
            Refresh order
          </button>
        )}
        {pending?.state === 'done' && (
          <button
            className={button}
            onClick={() => {
              save(null)
              setOrder(undefined)
              setLinks({})
            }}
          >
            New order
          </button>
        )}
        {busy && <p role="status">Working…</p>}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </fieldset>
    </details>
  )
}
