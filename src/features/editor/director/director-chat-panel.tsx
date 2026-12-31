import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from '@tanstack/react-router'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  Clapperboard,
  History,
  Loader2,
  Mic,
  MicOff,
  Plus,
  Send,
  Square,
  Trash2,
  Wrench,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/shared/ui/cn'
import { useWalletContext } from '@/context/wallet-context'
import { useCredits } from '@/features/editor/deps/credits-contract'
import {
  useItemsStore,
  useTimelineSettingsStore,
} from '@/features/editor/deps/timeline-store-contract'
import { useGenerativeAuth } from '@/features/editor/deps/generative'
import { usePremiumMembership } from '@/features/editor/deps/live-ai'
import { isLiveStyleEnabledClient } from '@/features/editor/deps/live-style'
import { useSmartWalletOps } from '@/hooks/use-smart-wallet-ops'
import { getDirectorTreasuryAddress } from './build-director-payment'
import { confirmDirectorInvoice } from './confirm-director-invoice'
import { fetchDirectorServerQuote } from './fetch-director-server-quote'
import { DirectorInvoiceCard, type PendingDirectorInvoice } from './director-invoice-card'
import { DirectorSessionPacks } from './director-session-packs'
import { DirectorConversationSwitcher, DirectorHistoryDialog } from './director-past-briefs'
import { briefTitleFromPrompt, type DirectorSessionTranscript } from './director-past-sessions'
import { DirectorMarkdown } from './director-markdown'
import { splitTextWithDirectorLinks } from './director-links'
import { DirectorMessageActions } from './director-message-actions'
import type { DirectorTtsAuth } from './director-tts'
import { useSpeechRecognition } from './use-speech-recognition'
import {
  isReleasedDirectorPaymentExpired,
  releasedDirectorPaymentDeadlineMs,
  useDirectorStore,
} from './director-store'
import {
  buildDirectorTimelineAudioContext,
  formatTimelineAudioForPrompt,
  publicAudioUriForDirector,
} from './timeline-audio'
import { DirectorBatchPanel } from '../seedance/director-batch-panel'
import { findStoryboardShotsFromMessages } from '../seedance/parse-storyboard-shots'
import { isSeedanceGenerateEnabled } from '@/config/seedance'
import { DirectorModeSwitcher } from './local-gemma/director-mode-switcher'
import { detectLocalGemmaSupport } from './local-gemma/local-gemma-engine'
import type { DirectorMode } from './local-gemma/local-gemma-types'

const SUGGESTIONS: { key: string; text: string; label: string }[] = [
  {
    key: 'storyboard',
    label: 'Storyboard',
    text: 'Storyboard a beat-synced music video for this track',
  },
  {
    key: 'mood',
    label: 'Mood board',
    text: 'Research visual references for a dark synthwave mood',
  },
  {
    key: 'cuts',
    label: 'Cut points',
    text: 'Propose cut points every 4 bars at 120 BPM',
  },
]

function localSetupLabel(
  localStatus: string,
  t: (key: string, opts?: { defaultValue: string }) => string,
): string | null {
  if (localStatus === 'loading') {
    return t('director.status.initializing', { defaultValue: 'Initializing' })
  }
  if (localStatus === 'downloading') {
    return t('director.status.downloading', { defaultValue: 'Downloading' })
  }
  return null
}

function statusLabel(
  phase: string,
  streamingText: string,
  runningTools: number,
  paying: boolean,
  isLocalMode: boolean,
  localStatus: string,
  t: (key: string, opts?: { defaultValue: string }) => string,
): string {
  if (paying) return t('director.status.paying', { defaultValue: 'Paying' })
  if (isLocalMode) {
    const setup = localSetupLabel(localStatus, t)
    if (setup) return setup
  }
  if (phase !== 'streaming') {
    return t('director.status.ready', { defaultValue: 'Ready' })
  }
  if (runningTools > 0) {
    return t('director.status.working', { defaultValue: 'Working' })
  }
  if (streamingText) {
    return t('director.status.writing', { defaultValue: 'Writing' })
  }
  return isLocalMode
    ? t('director.status.drafting', { defaultValue: 'Drafting' })
    : t('director.status.thinking', { defaultValue: 'Thinking' })
}

function AgentMark({ variant = 'agent' }: { variant?: 'agent' | 'tool' | 'error' | 'busy' }) {
  return (
    <div
      className={cn(
        'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border',
        variant === 'error' && 'border-destructive/40 bg-destructive/10 text-destructive',
        variant === 'tool' && 'border-border bg-secondary/40 text-muted-foreground',
        (variant === 'agent' || variant === 'busy') &&
          'border-primary/30 bg-primary/10 text-primary',
      )}
    >
      {variant === 'tool' ? (
        <Wrench className="h-3 w-3" />
      ) : variant === 'busy' ? (
        <Loader2 className="h-3 w-3 animate-spin text-primary" />
      ) : (
        <Clapperboard className="h-3 w-3" strokeWidth={1.75} />
      )}
    </div>
  )
}

function directorMessageText(content: unknown): string {
  return typeof content === 'string' ? content : 'Director request failed'
}

function DirectorPlainTextWithLinks({ text }: { text: string }) {
  const segments = splitTextWithDirectorLinks(text)
  return (
    <>
      {segments.map((segment, index) =>
        segment.type === 'link' ? (
          <a
            key={index}
            href={segment.href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 wrap-anywhere hover:opacity-80"
          >
            {segment.text}
          </a>
        ) : (
          segment.text
        ),
      )}
    </>
  )
}

function DirectorMessage({
  role,
  content,
  source,
  onSwitchToCloud,
  getTtsAuth,
}: {
  role: 'user' | 'assistant' | 'tool' | 'error'
  content: unknown
  source?: DirectorMode
  onSwitchToCloud?: () => void
  getTtsAuth?: () => Promise<DirectorTtsAuth | null>
}) {
  const text = directorMessageText(content)
  if (role === 'user') {
    return (
      <div className="flex justify-end gap-2.5">
        <div className="min-w-0 max-w-[88%] rounded-2xl rounded-br-md bg-primary px-3 py-2 text-[12px] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-primary-foreground">
          {text}
        </div>
      </div>
    )
  }

  if (role === 'assistant') {
    return (
      <div className="flex justify-start gap-2.5">
        <AgentMark variant="agent" />
        <div className="max-w-[88%] min-w-0 pt-0.5 text-foreground/95">
          {source === 'local' && (
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] tracking-wider text-emerald-300 uppercase">
                Local Draft · Gemma 4
              </span>
              {onSwitchToCloud && (
                <button
                  type="button"
                  onClick={onSwitchToCloud}
                  className="text-[10px] text-muted-foreground underline underline-offset-2 transition-colors hover:text-primary"
                >
                  Upgrade to Cloud Pro
                </button>
              )}
            </div>
          )}
          <DirectorMarkdown content={text} />
          <DirectorMessageActions text={text} getTtsAuth={getTtsAuth} />
        </div>
      </div>
    )
  }

  const markVariant = role === 'tool' ? 'tool' : 'error'

  return (
    <div className="flex justify-start gap-2.5">
      <AgentMark variant={markVariant} />
      <div
        className={cn(
          'max-w-[88%] min-w-0 wrap-anywhere whitespace-pre-wrap text-[12px] leading-relaxed',
          role === 'tool' &&
            'rounded-md border border-border/80 bg-secondary/25 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground',
          role === 'error' &&
            'rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-destructive',
        )}
      >
        <DirectorPlainTextWithLinks text={text} />
      </div>
    </div>
  )
}

function sameProjectScope(a?: string, b?: string): boolean {
  return !a || !b || a === b
}

function sameWalletAddress(a?: string, b?: string): boolean {
  return !a || !b || a.toLowerCase() === b.toLowerCase()
}

function canUseReleasedPayment(
  releasedPayment: { projectId?: string; walletAddress?: string; quoteExpiresAtMs?: number } | null,
  busy: boolean,
  projectId?: string,
  account?: string,
): boolean {
  if (!releasedPayment || busy || isReleasedDirectorPaymentExpired(releasedPayment)) {
    return false
  }
  return (
    sameProjectScope(releasedPayment.projectId, projectId) &&
    sameWalletAddress(releasedPayment.walletAddress, account)
  )
}

function DirectorReleasedPaymentBanner({
  disabled,
  onRetry,
  onDismiss,
  t,
}: {
  disabled: boolean
  onRetry: () => void
  onDismiss: () => void
  t: (key: string, opts?: { defaultValue: string }) => string
}) {
  return (
    <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-3">
      <p className="text-[12px] leading-relaxed text-amber-100">
        {t('director.error.paymentReleasedHint', {
          defaultValue:
            'Your CRTVAI payment was released after the failure. Retry this brief without paying again.',
        })}
      </p>
      <div className="mt-2.5 flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 text-[11px]"
          disabled={disabled}
          onClick={onDismiss}
        >
          {t('director.error.dismissReleasedPayment', { defaultValue: 'Dismiss' })}
        </Button>
        <Button
          type="button"
          size="sm"
          className="h-8 text-[11px]"
          disabled={disabled}
          onClick={onRetry}
        >
          {t('director.error.retryWithoutPaying', { defaultValue: 'Retry without paying' })}
        </Button>
      </div>
    </div>
  )
}

// fallow-ignore-next-line complexity
export const DirectorChatPanel = memo(function DirectorChatPanel() {
  const { t } = useTranslation()
  const reduceMotion = useReducedMotion()
  const messages = useDirectorStore((s) => s.messages)
  const phase = useDirectorStore((s) => s.phase)
  const streamingText = useDirectorStore((s) => s.streamingText)
  const toolCalls = useDirectorStore((s) => s.toolCalls)
  const submit = useDirectorStore((s) => s.submit)
  const submitLocal = useDirectorStore((s) => s.submitLocal)
  const preloadLocal = useDirectorStore((s) => s.preloadLocal)
  const checkLocalCache = useDirectorStore((s) => s.checkLocalCache)
  const mode = useDirectorStore((s) => s.mode)
  const setMode = useDirectorStore((s) => s.setMode)
  const localStatus = useDirectorStore((s) => s.localStatus)
  const localCached = useDirectorStore((s) => s.localCached)
  const localProgress = useDirectorStore((s) => s.localProgress)
  const localTransfer = useDirectorStore((s) => s.localTransfer)
  const reportLocalError = useDirectorStore((s) => s.reportLocalError)
  const localSupport = useMemo(() => detectLocalGemmaSupport(), [])
  const isLocalMode = mode === 'local'

  useEffect(() => {
    if (localSupport.supported) {
      void checkLocalCache()
    }
  }, [checkLocalCache, localSupport.supported])
  const cancel = useDirectorStore((s) => s.cancel)
  const clearChat = useDirectorStore((s) => s.clearChat)
  const sessionId = useDirectorStore((s) => s.sessionId)
  const openConversation = useDirectorStore((s) => s.openConversation)
  const switchConversation = useDirectorStore((s) => s.switchConversation)
  const startNewConversation = useDirectorStore((s) => s.startNewConversation)
  const forgetConversation = useDirectorStore((s) => s.forgetConversation)
  const parkedConversations = useDirectorStore((s) => s.parkedConversations)
  const [historyOpen, setHistoryOpen] = useState(false)
  const releasedPayment = useDirectorStore((s) => s.releasedPayment)
  const clearReleasedPayment = useDirectorStore((s) => s.clearReleasedPayment)

  const { projectId } = useParams({ from: '/editor/$projectId' })

  const {
    account,
    connect,
    authenticated,
    configured: walletConfigured,
    getAccessToken,
  } = useWalletContext()
  const generativeAuth = useGenerativeAuth()
  const getTtsAuth = useCallback(async (): Promise<DirectorTtsAuth | null> => {
    if (!generativeAuth) return null
    const token = (await generativeAuth.getAccessToken())?.trim()
    return token ? { token, signerAddress: generativeAuth.signerAddress } : null
  }, [generativeAuth])
  const { balance, refreshBalance } = useCredits()
  const { isPremiumMember } = usePremiumMembership(account)
  const liveStyleFeatureReady = isLiveStyleEnabledClient()
  const { sendOps, ready: walletOpsReady } = useSmartWalletOps()
  const canPayOnChain = Boolean(getDirectorTreasuryAddress() && walletOpsReady)
  const hasCrtvai = balance > 0

  const timelineItems = useItemsStore((s) => s.items)
  const fps = useTimelineSettingsStore((s) => s.fps)
  const audioContext = useMemo(
    () => buildDirectorTimelineAudioContext(timelineItems, fps),
    [timelineItems, fps],
  )
  const hasTimelineAudio = audioContext.hasAudio

  const [input, setInput] = useState('')
  const [pendingInvoice, setPendingInvoice] = useState<PendingDirectorInvoice | null>(null)
  const [paying, setPaying] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const busy = phase !== 'idle' || paying || pendingInvoice !== null

  const handleOpenTranscript = useCallback(
    (transcript: DirectorSessionTranscript) => {
      const messages = transcript.messages.map((message) =>
        message.role === 'user'
          ? {
              role: message.role,
              content: briefTitleFromPrompt(message.content) || message.content,
            }
          : { role: message.role, content: message.content },
      )
      if (!openConversation({ sessionId: transcript.sessionId, messages })) {
        toast.error('Wait for the Director to finish before switching briefs.')
        return
      }
      if (transcript.source === 'empty') {
        toast.info('No saved transcript for this brief — you can still continue it.')
      } else if (transcript.source === 'storyboards') {
        toast.info('Older brief: only the Director’s replies were saved.')
      }
    },
    [openConversation],
  )

  const handleSwitchConversation = useCallback(
    (key: string) => {
      if (!switchConversation(key)) {
        toast.error('Wait for the Director to finish before switching briefs.')
      }
    },
    [switchConversation],
  )

  const handleNewConversation = useCallback(() => {
    if (busy) return
    setInput('')
    startNewConversation()
  }, [busy, startNewConversation])
  const runningTools = toolCalls.filter((call) => call.status === 'running')
  const isEmpty = messages.length === 0 && phase === 'idle' && !pendingInvoice
  const status = statusLabel(
    phase,
    streamingText,
    runningTools.length,
    paying,
    isLocalMode,
    localStatus,
    t,
  )
  const storyboardShots = useMemo(() => findStoryboardShotsFromMessages(messages), [messages])
  const batchRenderEnabled = isSeedanceGenerateEnabled()

  const baseInputBeforeSpeechRef = useRef('')
  const lastSpeechTranscriptRef = useRef('')

  const handleTranscript = useCallback((transcript: string) => {
    const base = baseInputBeforeSpeechRef.current
    lastSpeechTranscriptRef.current = transcript
    const next = base ? `${base.trim()} ${transcript}` : transcript
    setInput(next)
  }, [])

  const handleSpeechError = useCallback((errorMsg: string) => {
    toast.error(errorMsg)
  }, [])

  const { isListening, toggleListening, stopListening } = useSpeechRecognition({
    onTranscript: handleTranscript,
    onError: handleSpeechError,
  })

  const handleComposerInputChange = useCallback(
    (value: string) => {
      if (isListening) {
        const spoken = lastSpeechTranscriptRef.current
        if (spoken && value.endsWith(spoken)) {
          baseInputBeforeSpeechRef.current = value.slice(0, value.length - spoken.length).trimEnd()
        } else {
          baseInputBeforeSpeechRef.current = value
          lastSpeechTranscriptRef.current = ''
        }
      }
      setInput(value)
    },
    [isListening],
  )

  const handleMicClick = useCallback(() => {
    if (!isListening) {
      baseInputBeforeSpeechRef.current = input
      lastSpeechTranscriptRef.current = ''
    }
    toggleListening()
  }, [input, isListening, toggleListening])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [messages, phase, streamingText, toolCalls, pendingInvoice, paying])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`
  }, [input])

  const queueInvoice = useCallback(
    // fallow-ignore-next-line complexity
    async (text: string) => {
      stopListening()
      const trimmed = text.trim()
      if (!trimmed) return
      if (!hasTimelineAudio || !audioContext.primary) {
        reportLocalError(
          t('director.error.noTimelineAudio', {
            defaultValue:
              'Add an audio clip (or unmuted video) to the timeline before briefing the Director. Beat-synced storyboards need a track on the timeline.',
          }),
        )
        return
      }

      if (walletConfigured && !authenticated) {
        connect()
        reportLocalError(
          t('director.error.connectWallet', {
            defaultValue: 'Connect your wallet to pay for the Director in CRTVAI.',
          }),
        )
        return
      }

      if (walletConfigured && authenticated && !hasCrtvai) {
        reportLocalError(
          t('director.error.zeroBalance', {
            defaultValue: 'Your CRTVAI balance is empty. Buy credits below, then brief again.',
          }),
        )
        return
      }

      const token = generativeAuth ? await generativeAuth.getAccessToken() : null
      if (!token) {
        if (walletConfigured) connect()
        reportLocalError(
          t('director.error.connectWallet', {
            defaultValue: 'Connect your wallet to pay for the Director in CRTVAI.',
          }),
        )
        return
      }

      if (!generativeAuth?.signerAddress) {
        reportLocalError(
          t('director.error.connectWallet', {
            defaultValue: 'Connect your wallet to pay for the Director in CRTVAI.',
          }),
        )
        return
      }

      const quote = await fetchDirectorServerQuote(
        { token, signerAddress: generativeAuth.signerAddress },
        { audioDurationSeconds: audioContext.primary.durationSeconds },
      )
      if (!quote) {
        reportLocalError(
          t('director.error.noQuote', {
            defaultValue: 'Could not price this brief from timeline audio.',
          }),
        )
        return
      }

      setInput('')
      setPendingInvoice({
        brief: trimmed,
        apiPrompt: `${trimmed}\n\n${formatTimelineAudioForPrompt(audioContext)}`,
        audioUri: publicAudioUriForDirector(audioContext.primary.src),
        projectId,
        quote,
      })
    },
    [
      audioContext,
      authenticated,
      connect,
      generativeAuth,
      hasCrtvai,
      hasTimelineAudio,
      isPremiumMember,
      reportLocalError,
      stopListening,
      t,
      walletConfigured,
      projectId,
      account,
    ],
  )

  const cancelInvoice = useCallback(() => {
    setPendingInvoice(null)
    setPaying(false)
  }, [])

  useEffect(() => {
    if (!releasedPayment) return
    const deadlineMs = releasedDirectorPaymentDeadlineMs(releasedPayment)
    if (deadlineMs === null) return
    const remainingMs = Math.max(0, deadlineMs - Date.now())
    const timer = window.setTimeout(() => {
      clearReleasedPayment()
    }, remainingMs)
    return () => window.clearTimeout(timer)
  }, [clearReleasedPayment, releasedPayment])

  const canRetryReleasedPayment = canUseReleasedPayment(releasedPayment, busy, projectId, account)

  const retryReleasedPayment = useCallback(async () => {
    if (!releasedPayment || busy) return
    if (isReleasedDirectorPaymentExpired(releasedPayment)) {
      clearReleasedPayment()
      reportLocalError(
        t('director.error.releasedPaymentExpired', {
          defaultValue:
            'Your released payment quote expired after 15 minutes. Brief again to request a new quote.',
        }),
      )
      return
    }
    const token = (await getAccessToken())?.trim()
    if (!token) {
      if (walletConfigured) connect()
      reportLocalError(
        t('director.error.connectWallet', {
          defaultValue: 'Connect your wallet to pay for the Director in CRTVAI.',
        }),
      )
      return
    }
    await submit(releasedPayment.brief, {
      ...releasedPayment,
      accessToken: token,
    })
  }, [
    busy,
    clearReleasedPayment,
    connect,
    getAccessToken,
    releasedPayment,
    reportLocalError,
    submit,
    t,
    walletConfigured,
  ])

  const confirmInvoice = useCallback(async () => {
    if (!pendingInvoice || paying) return
    setPaying(true)
    try {
      await confirmDirectorInvoice({
        invoice: pendingInvoice,
        balance,
        canPayOnChain,
        account,
        signerAddress: generativeAuth?.signerAddress,
        getAccessToken,
        sendOps,
        refreshBalance,
        submit,
      })
      setPendingInvoice(null)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Payment failed'
      reportLocalError(message)
    } finally {
      setPaying(false)
    }
  }, [
    account,
    balance,
    canPayOnChain,
    generativeAuth?.signerAddress,
    getAccessToken,
    paying,
    pendingInvoice,
    refreshBalance,
    reportLocalError,
    sendOps,
    submit,
  ])

  const handleSendBrief = useCallback(
    (text: string) => {
      if (isLocalMode) {
        stopListening()
        const trimmed = text.trim()
        if (!trimmed) return
        setInput('')
        void submitLocal(trimmed, {
          audioDurationSeconds: audioContext.primary?.durationSeconds,
          audioName: audioContext.primary?.label,
        })
        return
      }
      void queueInvoice(text)
    },
    [audioContext.primary, isLocalMode, queueInvoice, stopListening, submitLocal],
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        if (!busy) handleSendBrief(input)
      }
    },
    [busy, handleSendBrief, input],
  )

  return (
    <div
      className="relative flex h-full min-h-0 flex-col overflow-hidden"
      data-live-style-ready={liveStyleFeatureReady ? 'true' : 'false'}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_80%_at_50%_-10%,oklch(0.68_0.19_45_/_0.14),transparent_55%),linear-gradient(180deg,oklch(0.14_0_0)_0%,oklch(0.12_0_0)_100%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent"
      />

      <header className="relative z-10 flex shrink-0 items-center gap-3 border-b border-border/60 px-3 py-2.5">
        <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-primary/35 bg-primary/10">
          <Clapperboard className="h-4 w-4 text-primary" strokeWidth={1.75} />
          <span
            className={cn(
              'absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-[oklch(0.14_0_0)]',
              phase !== 'idle' || paying
                ? 'bg-primary'
                : hasTimelineAudio
                  ? 'bg-emerald-400/90'
                  : 'bg-amber-400/90',
              (phase !== 'idle' || paying) && !reduceMotion && 'animate-pulse',
            )}
            aria-hidden
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <h2 className="truncate text-[13px] font-semibold tracking-tight text-foreground">
              {t('director.identity.name', { defaultValue: 'Creative Director' })}
            </h2>
            <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
              {status}
            </span>
          </div>
          <p className="truncate text-[11px] text-muted-foreground">
            {paying
              ? t('director.identity.paying', { defaultValue: 'Confirming CRTVAI payment…' })
              : isLocalMode && (localStatus === 'downloading' || localStatus === 'loading')
                ? t('director.identity.localDownloading', {
                    defaultValue: 'Gemma 4 · Saved in this browser after setup',
                  })
                : phase !== 'idle'
                  ? isLocalMode
                    ? t('director.identity.localBusy', {
                        defaultValue: 'Drafting locally on WebGPU (Gemma 4)…',
                      })
                    : t('director.identity.busy', {
                        defaultValue: 'Planning against Vertex Agent Engine…',
                      })
                  : isLocalMode
                    ? t('director.identity.localIdle', {
                        defaultValue: 'Free on-device Gemma 4 · no CRTVAI needed',
                      })
                    : hasTimelineAudio
                      ? t('director.identity.idleWithAudio', {
                          defaultValue: 'Timeline audio ready · priced per audio minute',
                        })
                      : t('director.identity.idleNeedsAudio', {
                          defaultValue: 'Place audio on the timeline to unlock the Director',
                        })}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-muted-foreground"
          onClick={() => setHistoryOpen(true)}
          aria-label={t('director.history.open', { defaultValue: 'Briefs & conversations' })}
          title={t('director.history.open', { defaultValue: 'Briefs & conversations' })}
        >
          <History className="h-3.5 w-3.5" />
        </Button>
        {messages.length > 0 && (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-muted-foreground"
            onClick={handleNewConversation}
            disabled={busy}
            aria-label={t('director.newBrief', { defaultValue: 'New brief' })}
            title={t('director.newBrief', {
              defaultValue: 'New brief (keeps this conversation open)',
            })}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        )}
        {messages.length > 0 && (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-muted-foreground"
            onClick={() => {
              cancelInvoice()
              clearChat()
            }}
            disabled={phase !== 'idle' || paying}
            aria-label={t('director.clear', { defaultValue: 'Clear session' })}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </header>

      <DirectorModeSwitcher
        mode={mode}
        onModeChange={(nextMode) => {
          if (pendingInvoice) cancelInvoice()
          setMode(nextMode)
        }}
        onPreloadLocal={() => void preloadLocal()}
        localSupported={localSupport.supported}
        localUnsupportedReason={localSupport.reason}
        localStatus={localStatus}
        localCached={localCached}
        localProgress={localProgress}
        localTransfer={localTransfer}
        disabled={phase !== 'idle' || paying}
      />

      <DirectorConversationSwitcher
        conversations={parkedConversations}
        busy={busy}
        onSwitch={handleSwitchConversation}
      />

      <DirectorHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        walletAddress={account}
        signerAddress={generativeAuth?.signerAddress}
        getAccessToken={getAccessToken}
        projectId={projectId}
        activeSessionId={sessionId}
        busy={busy}
        parkedConversations={parkedConversations}
        onOpenTranscript={handleOpenTranscript}
        onSwitchConversation={handleSwitchConversation}
        onDeleted={forgetConversation}
      />

      <div
        ref={scrollRef}
        className="relative z-10 min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-4"
      >
        <AnimatePresence mode="wait">
          {isEmpty && (
            <motion.div
              key="empty"
              initial={reduceMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0, y: -6 }}
              transition={{ duration: 0.35, ease: [0.23, 1, 0.32, 1] }}
              className="flex min-h-[70%] flex-col justify-center gap-6 py-2"
            >
              <div className="space-y-2">
                <p className="font-mono text-[10px] tracking-[0.2em] text-primary/80 uppercase">
                  {t('director.empty.eyebrow', { defaultValue: 'Session' })}
                </p>
                <h3 className="text-[22px] leading-tight font-semibold tracking-tight text-foreground">
                  {t('director.empty.title', { defaultValue: 'Brief the Director' })}
                </h3>
                <p className="max-w-[22rem] text-[12px] leading-relaxed text-muted-foreground">
                  {hasTimelineAudio
                    ? t('director.empty.intro', {
                        defaultValue:
                          'Describe the cut you want. You’ll see a CRTVAI invoice priced by timeline audio minutes before generation starts.',
                      })
                    : t('director.empty.introNeedsAudio', {
                        defaultValue:
                          'Drop a track onto the timeline first. The Director builds beat-synced storyboards from audio already in your edit.',
                      })}
                </p>
                <p className="text-[11px] text-muted-foreground/90">
                  {t('director.empty.tagline', {
                    defaultValue:
                      'Cloud Director · beat-synced research · pay per minute of audio.',
                  })}
                </p>
              </div>

              {walletConfigured && authenticated && !hasCrtvai && <DirectorSessionPacks />}

              <ul className="space-y-1.5">
                {SUGGESTIONS.map((suggestion, index) => (
                  <motion.li
                    key={suggestion.key}
                    initial={reduceMotion ? false : { opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{
                      delay: reduceMotion ? 0 : 0.08 + index * 0.05,
                      duration: 0.3,
                      ease: [0.23, 1, 0.32, 1],
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleSendBrief(suggestion.text)}
                      disabled={(!isLocalMode && !hasTimelineAudio) || busy}
                      className={cn(
                        'group flex w-full items-center gap-3 rounded-md border border-border/70 bg-secondary/20 px-3 py-2.5 text-left transition-colors',
                        isLocalMode || hasTimelineAudio
                          ? 'hover:border-primary/40 hover:bg-primary/5'
                          : 'cursor-not-allowed opacity-45',
                      )}
                    >
                      <span className="font-mono text-[10px] text-muted-foreground tabular-nums group-hover:text-primary">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[12px] font-medium text-foreground">
                          {suggestion.label}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {suggestion.text}
                        </span>
                      </span>
                    </button>
                  </motion.li>
                ))}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>

        {messages.map((message) => (
          <DirectorMessage
            key={message.id}
            role={message.role}
            content={message.content}
            source={message.source}
            onSwitchToCloud={message.source === 'local' ? () => setMode('cloud') : undefined}
            getTtsAuth={getTtsAuth}
          />
        ))}

        {canRetryReleasedPayment && (
          <DirectorReleasedPaymentBanner
            disabled={busy}
            onRetry={() => void retryReleasedPayment()}
            onDismiss={clearReleasedPayment}
            t={t}
          />
        )}

        {pendingInvoice && (
          <DirectorInvoiceCard
            invoice={pendingInvoice}
            balance={balance}
            canPayOnChain={canPayOnChain}
            paying={paying}
            onConfirm={() => void confirmInvoice()}
            onCancel={cancelInvoice}
            t={t}
          />
        )}

        {batchRenderEnabled && storyboardShots && phase === 'idle' && !pendingInvoice && (
          <DirectorBatchPanel
            shots={storyboardShots}
            storyboardId={sessionId ?? undefined}
            disabled={paying}
          />
        )}

        {phase === 'streaming' && streamingText && (
          <div className="flex justify-start gap-2.5">
            <AgentMark />
            <div className="max-w-[88%] min-w-0 pt-0.5 text-foreground/95">
              <DirectorMarkdown content={streamingText} isStreaming />
            </div>
          </div>
        )}

        {phase === 'streaming' && !streamingText && runningTools.length === 0 && (
          <div className="flex items-center gap-2.5 text-[12px] text-muted-foreground">
            <AgentMark variant="busy" />
            {isLocalMode
              ? localStatus === 'downloading' || localStatus === 'loading'
                ? t('director.status.localDownloading', {
                    defaultValue: 'Preparing Gemma 4 for your draft…',
                  })
                : t('director.status.localWarmup', {
                    defaultValue: 'Drafting locally with Gemma 4 on WebGPU…',
                  })
              : t('director.status.planning', { defaultValue: 'Director is planning…' })}
          </div>
        )}

        {runningTools.length > 0 && (
          <div className="ml-8 space-y-1.5">
            {runningTools.map((call) => (
              <div
                key={call.id}
                className="inline-flex items-center gap-2 rounded-md border border-border/70 bg-secondary/30 px-2.5 py-1 font-mono text-[11px] text-muted-foreground"
              >
                <Loader2 className="h-3 w-3 animate-spin text-primary" />
                <span className="text-foreground/80">{call.name}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="relative z-10 shrink-0 border-t border-border/60 bg-[oklch(0.13_0_0_/_0.85)] px-3 py-2.5 backdrop-blur-sm">
        <label className="sr-only" htmlFor="director-prompt">
          {t('director.composer.placeholder', { defaultValue: 'Brief the Director…' })}
        </label>
        <div className="flex items-end gap-2 rounded-xl border border-border/80 bg-secondary/30 p-1.5 transition-colors focus-within:border-primary/45">
          <textarea
            id="director-prompt"
            ref={textareaRef}
            value={input}
            onChange={(event) => handleComposerInputChange(event.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            disabled={Boolean(pendingInvoice) || paying}
            placeholder={
              hasTimelineAudio
                ? t('director.composer.placeholder', { defaultValue: 'Brief the Director…' })
                : t('director.composer.placeholderNeedsAudio', {
                    defaultValue: 'Add timeline audio first…',
                  })
            }
            className="max-h-28 min-h-[2.5rem] flex-1 resize-none bg-transparent px-2 py-2 text-[12px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70 disabled:opacity-50"
          />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className={cn(
              'h-9 w-9 shrink-0 rounded-lg text-muted-foreground transition-all hover:bg-secondary/60 hover:text-foreground',
              isListening &&
                'border border-destructive/50 bg-destructive/15 text-destructive hover:bg-destructive/20 hover:text-destructive animate-pulse',
            )}
            onClick={handleMicClick}
            disabled={Boolean(pendingInvoice) || paying}
            title={isListening ? 'Stop listening' : 'Talk to Creative Director (Voice dictation)'}
            aria-label={isListening ? 'Stop voice dictation' : 'Start voice dictation'}
          >
            {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </Button>

          {phase === 'streaming' ? (
            <Button
              size="icon"
              variant="secondary"
              className="h-9 w-9 shrink-0 rounded-lg"
              onClick={cancel}
              aria-label={t('director.cancel', { defaultValue: 'Stop' })}
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </Button>
          ) : (
            <Button
              size="icon"
              className="h-9 w-9 shrink-0 rounded-lg"
              disabled={busy || !input.trim() || (!isLocalMode && !hasTimelineAudio)}
              onClick={() => handleSendBrief(input)}
              aria-label={t('director.send', { defaultValue: 'Send brief' })}
            >
              <Send className="h-4 w-4" />
            </Button>
          )}
        </div>
        <p className="mt-1.5 px-0.5 font-mono text-[10px] tracking-wide text-muted-foreground/80">
          {isLocalMode
            ? t('director.composer.hintLocal', {
                defaultValue:
                  'Free on-device Gemma 4 · no CRTVAI needed · storyboards unlock 1-click paid render quotes',
              })
            : hasTimelineAudio
              ? t('director.composer.hintPaid', {
                  defaultValue: 'Enter queues an invoice · CRTVAI charged per audio minute',
                })
              : t('director.composer.hintNeedsAudio', {
                  defaultValue: 'Timeline audio required for beat-synced storyboards',
                })}
        </p>
      </div>
    </div>
  )
})
