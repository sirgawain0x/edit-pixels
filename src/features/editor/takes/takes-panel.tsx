import { useEffect, useRef, useState } from 'react'
import { formatUnits } from 'viem'
import { toast } from 'sonner'
import { useSmartWalletOps } from '@/hooks/use-smart-wallet-ops'
import type { VideoItem } from '@/types/timeline'
import type { TakeLine, TakeOrder, TakeScene, Suggestion } from '@/types/director-takes'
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
const field = 'w-full rounded border bg-background p-1'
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

function OrderLineItem({
  line,
  pending,
  link,
}: {
  line: TakeLine
  pending: boolean
  link?: string
}) {
  const statusText = pending ? ' · ' + (line.credited ? 'credited' : line.state) : ''
  return (
    <div className="border-t pt-1">
      <div>
        {line.shotId} · {line.service === 'review' ? 'Gemini review' : line.service}
      </div>
      <div>
        {amount(line.wei)} CRTVAI{statusText}
      </div>
      {line.state === 'uncertain' && (
        <p role="alert">Provider confirmation pending. Do not pay again.</p>
      )}
      {line.state === 'failed' && <p>Check this scene before export.</p>}
      {line.reason && (
        <p>
          {line.winner} · {line.reason}
        </p>
      )}
      {link && <video className="w-full" controls muted preload="none" src={link} />}
    </div>
  )
}

function orderIntroText(order: TakeOrder, hasClip: boolean) {
  const base = hasClip
    ? 'Output will go to your media library.'
    : 'Gemini reviews paired videos. You can swap takes later.'
  const metaNote = order.lines.some((l) => l.service === 'muse')
    ? ' Muse uses Meta cloud processing.'
    : ''
  return base + metaNote
}

function OrderApprovalButtons({
  due,
  ready,
  onEdit,
  onApprove,
}: {
  due: string
  ready: boolean
  onEdit: () => void
  onApprove: () => void
}) {
  return (
    <div className="flex flex-wrap gap-1">
      <button className={button} onClick={onEdit}>
        Edit
      </button>
      <button className={button} disabled={!ready && BigInt(due) > 0n} onClick={onApprove}>
        Approve and render
      </button>
    </div>
  )
}

function canPlaceClipOrder(order: TakeOrder, clip: VideoItem | undefined, pending: Pending | null) {
  return Boolean(clip) && pending?.state === 'done' && order.lines.some((l) => l.state === 'ready')
}

function OrderSummary({
  order,
  clip,
  pending,
  links,
  ready,
  onEdit,
  onApprove,
  onPlaceClipResult,
}: {
  order: TakeOrder
  clip?: VideoItem
  pending: Pending | null
  links: Record<string, string>
  ready: boolean
  onEdit: () => void
  onApprove: () => void
  onPlaceClipResult: () => void
}) {
  const paidLabel = order.state === 'paid' || order.state === 'complete' ? 'Paid' : 'Due'
  return (
    <div className="space-y-2 break-words">
      {!pending && <p>{orderIntroText(order, Boolean(clip))}</p>}
      {order.lines.map((line) => (
        <OrderLineItem key={line.id} line={line} pending={Boolean(pending)} link={links[line.id]} />
      ))}
      {canPlaceClipOrder(order, clip, pending) && (
        <button className={button} onClick={onPlaceClipResult}>
          Place silent result on a new track
        </button>
      )}
      <p>Credits applied · {amount(order.applied)} CRTVAI</p>
      <strong>
        {paidLabel} · {amount(order.due)} CRTVAI
      </strong>
      {!pending && (
        <OrderApprovalButtons due={order.due} ready={ready} onEdit={onEdit} onApprove={onApprove} />
      )}
    </div>
  )
}

function PayingRecovery({
  pending,
  recoveryHash,
  onRecoveryHashChange,
  onVerify,
  onCancel,
}: {
  pending: Pending
  recoveryHash: string
  onRecoveryHashChange: (value: string) => void
  onVerify: () => void
  onCancel: () => void
}) {
  return (
    <div className="space-y-1 break-all">
      <p>
        Check your wallet for order {pending.id}. {pending.callId}
      </p>
      <input
        className={field}
        value={recoveryHash}
        placeholder="Existing payment transaction hash"
        onChange={(e) => onRecoveryHashChange(e.target.value)}
      />
      <button
        className={button}
        disabled={!/^0x[0-9a-fA-F]{64}$/.test(recoveryHash)}
        onClick={onVerify}
      >
        Verify existing payment
      </button>
      {!pending.callId && (
        <button className={button} onClick={onCancel}>
          Cancel unpaid checkout
        </button>
      )}
    </div>
  )
}

function RecoveryControls({
  pending,
  order,
  recoveryHash,
  onRecoveryHashChange,
  onVerify,
  onCancel,
  onRetryConfirm,
  onLibraryOnly,
  onRefresh,
  onReset,
}: {
  pending: Pending
  order?: TakeOrder
  recoveryHash: string
  onRecoveryHashChange: (value: string) => void
  onVerify: () => void
  onCancel: () => void
  onRetryConfirm: () => void
  onLibraryOnly: () => void
  onRefresh: () => void
  onReset: () => void
}) {
  const canSwitchToLibrary =
    pending.state === 'paid' && order?.state === 'complete' && pending.place
  return (
    <>
      {pending.state === 'paying' && (
        <PayingRecovery
          pending={pending}
          recoveryHash={recoveryHash}
          onRecoveryHashChange={onRecoveryHashChange}
          onVerify={onVerify}
          onCancel={onCancel}
        />
      )}
      {pending.state === 'confirm' && (
        <button className={button} onClick={onRetryConfirm}>
          Retry confirmation without paying again
        </button>
      )}
      {canSwitchToLibrary && (
        <button className={button} onClick={onLibraryOnly}>
          Import to library only
        </button>
      )}
      <button className={button} onClick={onRefresh}>
        Refresh order
      </button>
      {pending.state === 'done' && (
        <button className={button} onClick={onReset}>
          New order
        </button>
      )}
    </>
  )
}

function ClipSourceForm({
  prompt,
  operation,
  preview,
  onPromptChange,
  onOperationChange,
  onPreview,
  onQuote,
}: {
  prompt: string
  operation: 'extend' | 'restyle'
  preview?: Preview
  onPromptChange: (value: string) => void
  onOperationChange: (value: 'extend' | 'restyle') => void
  onPreview: (version: 'original' | 'edited') => void
  onQuote: () => void
}) {
  return (
    <>
      <textarea
        className={field}
        value={prompt}
        placeholder="Describe the next shot or new style"
        onChange={(e) => onPromptChange(e.target.value)}
      />
      <select
        className={field}
        value={operation}
        onChange={(e) => onOperationChange(e.target.value === 'extend' ? 'extend' : 'restyle')}
      >
        <option value="extend">Extend</option>
        <option value="restyle">Restyle</option>
      </select>
      <div className="flex flex-wrap gap-1">
        {(['original', 'edited'] as const).map((version) => (
          <button key={version} className={button} onClick={() => onPreview(version)}>
            Preview {version}
          </button>
        ))}
      </div>
      {preview && (
        <>
          <video className="w-full" src={preview.url} controls muted />
          <p>
            {preview.version} · source starts at {preview.start.toFixed(2)}s ·{' '}
            {preview.seconds.toFixed(2)}s in · {Math.ceil(preview.seconds)}s out · silent MP4
          </p>
          <p>
            Approve this exact preview for upload to private storage. After payment, Meta receives
            it and keeps generated videos for 30 days. Upload only footage you have permission to
            share.
          </p>
          <button className={button} disabled={!prompt.trim()} onClick={onQuote}>
            Approve upload and get quote
          </button>
        </>
      )}
    </>
  )
}

function StoryboardTakesForm({
  scenes,
  advice,
  onSuggest,
  onChangeScene,
  onQuote,
}: {
  scenes: TakeScene[]
  advice: Suggestion[]
  onSuggest: () => void
  onChangeScene: (index: number, patch: Partial<TakeScene>) => void
  onQuote: () => void
}) {
  return (
    <>
      <button className={button} onClick={onSuggest}>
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
              onChangeScene(i, { primary: e.target.value === 'muse' ? 'muse' : 'seedance' })
            }
          >
            <option value="seedance">Seedance</option>
            <option value="muse">Muse Video 2</option>
          </select>
          <label>
            <input
              type="checkbox"
              checked={s.pair}
              onChange={() => onChangeScene(i, { pair: !s.pair })}
            />{' '}
            Compare both with Gemini
          </label>
          {advice[i] && <p className="text-muted-foreground">{advice[i]?.reason}</p>}
        </div>
      ))}
      <button className={button} onClick={onQuote}>
        Get itemized quote
      </button>
    </>
  )
}

function initialScenes(shots?: DirectorStoryboardShotPayload[]): TakeScene[] {
  return (
    shots?.map((s) => ({
      shotId: s.shotId,
      prompt: s.prompt,
      ratio: s.aspectRatio || '16:9',
      duration: Math.max(4, Math.min(30, Math.ceil(s.duration ?? 5))),
      startSeconds: s.startSeconds,
      endSeconds: s.endSeconds,
      primary: 'seedance',
      pair: false,
    })) ?? []
  )
}

function useTakesPolling(pending: Pending | null, onRefresh: (p: Pending) => void) {
  const poll = useRef(() => {})
  useEffect(() => {
    poll.current = () => {
      if (pending) onRefresh(pending)
    }
  })
  useEffect(() => {
    if (!pending || (pending.state !== 'paid' && pending.state !== 'done')) return
    poll.current()
    if (pending.state === 'done') return
    const timer = setInterval(() => poll.current(), 20000)
    return () => clearInterval(timer)
  }, [pending])
}

function DraftTakesSection({
  clip,
  prompt,
  operation,
  preview,
  scenes,
  advice,
  onPromptChange,
  onOperationChange,
  onPreview,
  onSuggest,
  onChangeScene,
  onQuote,
}: {
  clip?: VideoItem
  prompt: string
  operation: 'extend' | 'restyle'
  preview?: Preview
  scenes: TakeScene[]
  advice: Suggestion[]
  onPromptChange: (value: string) => void
  onOperationChange: (value: 'extend' | 'restyle') => void
  onPreview: (version: 'original' | 'edited') => void
  onSuggest: () => void
  onChangeScene: (index: number, patch: Partial<TakeScene>) => void
  onQuote: () => void
}) {
  if (clip) {
    return (
      <ClipSourceForm
        prompt={prompt}
        operation={operation}
        preview={preview}
        onPromptChange={onPromptChange}
        onOperationChange={onOperationChange}
        onPreview={onPreview}
        onQuote={onQuote}
      />
    )
  }
  return (
    <StoryboardTakesForm
      scenes={scenes}
      advice={advice}
      onSuggest={onSuggest}
      onChangeScene={onChangeScene}
      onQuote={onQuote}
    />
  )
}

function CreditedNotice() {
  return (
    <p role="status">
      Payment arrived after the credit reservation changed. Your transfer was credited to your
      account. No renders were ordered.
    </p>
  )
}

function TakesStatusBanner({ busy, error }: { busy: boolean; error: string }) {
  return (
    <>
      {busy && <p role="status">Working…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </>
  )
}

function TakesOrderSection({
  order,
  clip,
  pending,
  links,
  ready,
  onEdit,
  onApprove,
  onPlaceClipResult,
}: {
  order: TakeOrder
  clip?: VideoItem
  pending: Pending | null
  links: Record<string, string>
  ready: boolean
  onEdit: () => void
  onApprove: () => void
  onPlaceClipResult: () => void
}) {
  if (order.state === 'credited') return <CreditedNotice />
  return (
    <OrderSummary
      order={order}
      clip={clip}
      pending={pending}
      links={links}
      ready={ready}
      onEdit={onEdit}
      onApprove={onApprove}
      onPlaceClipResult={onPlaceClipResult}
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
  const [scenes, setScenes] = useState<TakeScene[]>(() => initialScenes(shots))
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
  async function uploadPreview(target: VideoItem, source: Preview): Promise<TakeScene[]> {
    const { url, id } = await api<{ url: string; id: string }>('upload', {
      approved: true,
      bytes: source.blob.size,
    })
    const uploaded = await fetch(url, {
      method: 'PUT',
      body: source.blob,
      headers: { 'Content-Type': 'video/mp4' },
    })
    if (!uploaded.ok) throw new Error('Upload failed. No payment was requested.')
    return [
      {
        shotId: target.id,
        primary: 'muse',
        pair: false,
        ratio: source.ratio,
        duration: Math.ceil(source.seconds),
        prompt,
        source: { operation, version: source.version, id, seconds: source.seconds },
      },
    ]
  }
  async function quote() {
    const inputs = clip && preview ? await uploadPreview(clip, preview) : scenes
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
  async function cancelUnpaid(p: Pending) {
    if (!window.confirm('Only cancel if your wallet did not send a payment. Continue?')) return
    await api('cancel', { id: p.id })
    save(null)
    setOrder(undefined)
  }
  useTakesPolling(pending, (p) => void run(() => refresh(p)))
  const updateScene = (index: number, patch: Partial<TakeScene>) =>
    setScenes((current) =>
      current.map((scene, j) => (j === index ? { ...scene, ...patch } : scene)),
    )
  return (
    <details
      className="my-2 rounded-lg border border-primary/40 p-2 text-xs"
      open={pending ? true : undefined}
    >
      <summary className="cursor-pointer font-medium text-primary">
        {clip ? 'Muse · Extend or restyle' : 'Director · Compare takes'}
      </summary>
      <fieldset disabled={busy} className="mt-2 min-w-0 space-y-2">
        {!pending && !order && (
          <DraftTakesSection
            clip={clip}
            prompt={prompt}
            operation={operation}
            preview={preview}
            scenes={scenes}
            advice={advice}
            onPromptChange={setPrompt}
            onOperationChange={setOperation}
            onPreview={(version) =>
              void run(async () => {
                setPreview(undefined)
                const result = await prepare(clip!, version)
                setPreview({ ...result, url: URL.createObjectURL(result.blob) })
              })
            }
            onSuggest={() => void run(suggest)}
            onChangeScene={updateScene}
            onQuote={() => void run(quote)}
          />
        )}
        {order && (
          <TakesOrderSection
            order={order}
            clip={clip}
            pending={pending}
            links={links}
            ready={ready}
            onEdit={() => setOrder(undefined)}
            onApprove={() => void run(approve)}
            onPlaceClipResult={() => clip && void run(() => placeClipResult(order, clip))}
          />
        )}
        {pending && (
          <RecoveryControls
            pending={pending}
            order={order}
            recoveryHash={recoveryHash}
            onRecoveryHashChange={setRecoveryHash}
            onVerify={() => void run(() => confirm({ ...pending, txHash: recoveryHash }))}
            onCancel={() => void run(() => cancelUnpaid(pending))}
            onRetryConfirm={() => void run(() => confirm(pending))}
            onLibraryOnly={() => save({ ...pending, place: false })}
            onRefresh={() => void run(() => refresh(pending))}
            onReset={() => {
              save(null)
              setOrder(undefined)
              setLinks({})
            }}
          />
        )}
        <TakesStatusBanner busy={busy} error={error} />
      </fieldset>
    </details>
  )
}
