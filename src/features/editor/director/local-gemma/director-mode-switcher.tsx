/**
 * Mode switcher pill for Creative Director:
 * - Local Draft (Free · Gemma 4 WebGPU · one-time local download) — first/default when supported
 * - Cloud Pro (Vertex Gemini 3.8 Flash · full ADK swarm · CRTVAI)
 */

import { CheckCircle2, Cloud, Cpu, Download } from 'lucide-react'
import { cn } from '@/shared/ui/cn'
import type { DirectorMode, LocalGemmaStatus } from './local-gemma-types'

interface DirectorModeSwitcherProps {
  mode: DirectorMode
  onModeChange: (mode: DirectorMode) => void
  onPreloadLocal?: () => void
  localSupported: boolean
  localUnsupportedReason?: string
  localStatus: LocalGemmaStatus
  localCached: boolean
  localProgress: number
  localProgressFile: string | null
  disabled?: boolean
}

function ModeStatusLabel({
  mode,
  localStatus,
  localCached,
}: {
  mode: DirectorMode
  localStatus: LocalGemmaStatus
  localCached: boolean
}) {
  if (mode !== 'local') return <>Gemini 3.8 · CRTVAI</>
  if (localStatus === 'ready' || localStatus === 'generating') {
    return (
      <>
        <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
        <span>Gemma 4 ready</span>
      </>
    )
  }
  if (localCached) {
    return (
      <>
        <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
        <span>Gemma 4 · Cached</span>
      </>
    )
  }
  return <>Gemma 4 · ~2 GB cache</>
}

function LocalDownloadProgressBar({
  localStatus,
  localProgress,
  localProgressFile,
}: {
  localStatus: LocalGemmaStatus
  localProgress: number
  localProgressFile: string | null
}) {
  const fileSuffix = localProgressFile ? ` (${localProgressFile})` : ''
  const label =
    localStatus === 'downloading'
      ? `Downloading Gemma 4${fileSuffix} · grab a coffee, cached after first run`
      : 'Initializing WebGPU runtime…'

  return (
    <div className="mt-1.5 space-y-1">
      <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1 truncate">
          <Download className="h-2.5 w-2.5 shrink-0 text-emerald-400" />
          <span className="truncate">{label}</span>
        </span>
        <span className="font-mono tabular-nums">{localProgress}%</span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-secondary">
        <div
          className="h-full bg-emerald-400 transition-all duration-200"
          style={{ width: `${Math.max(4, Math.min(100, localProgress))}%` }}
        />
      </div>
    </div>
  )
}

export function DirectorModeSwitcher({
  mode,
  onModeChange,
  onPreloadLocal,
  localSupported,
  localUnsupportedReason,
  localStatus,
  localCached,
  localProgress,
  localProgressFile,
  disabled,
}: DirectorModeSwitcherProps) {
  const showProgress =
    mode === 'local' && (localStatus === 'downloading' || localStatus === 'loading')
  const showPreloadCta =
    mode === 'local' &&
    localSupported &&
    !localCached &&
    Boolean(onPreloadLocal) &&
    (localStatus === 'idle' || localStatus === 'error')
  const localDisabled = Boolean(disabled) || !localSupported

  return (
    <div className="relative z-10 shrink-0 border-b border-border/50 bg-secondary/15 px-3 py-1.5">
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Director inference mode"
          className="inline-flex rounded-lg border border-border/70 bg-background/60 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'local'}
            disabled={localDisabled}
            title={
              localSupported
                ? 'Free on-device Gemma 4 (WebGPU · one-time ~2 GB download)'
                : localUnsupportedReason
            }
            onClick={() => onModeChange('local')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
              mode === 'local'
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'text-muted-foreground hover:text-foreground',
              localDisabled && 'cursor-not-allowed opacity-45',
            )}
          >
            <Cpu className="h-3 w-3" />
            <span>Local Draft</span>
            <span className="rounded bg-emerald-500/15 px-1 py-0.5 font-mono text-[9px] text-emerald-300 uppercase">
              Free
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'cloud'}
            disabled={disabled}
            onClick={() => onModeChange('cloud')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
              mode === 'cloud'
                ? 'bg-primary/15 text-primary'
                : 'text-muted-foreground hover:text-foreground',
              disabled && 'cursor-not-allowed opacity-50',
            )}
          >
            <Cloud className="h-3 w-3" />
            <span>Cloud Pro</span>
          </button>
        </div>

        <span className="inline-flex items-center gap-1 truncate font-mono text-[10px] text-muted-foreground">
          <ModeStatusLabel mode={mode} localStatus={localStatus} localCached={localCached} />
        </span>
      </div>

      {showPreloadCta && (
        <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1.5">
          <span className="text-[10px] leading-snug text-muted-foreground">
            Step 1: One-time ~2 GB download to run Gemma 4 locally.
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={onPreloadLocal}
            className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-500/20 px-2 py-1 text-[10px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/30 disabled:opacity-50"
          >
            <Download className="h-3 w-3" />
            <span>Download model</span>
          </button>
        </div>
      )}

      {showProgress && (
        <LocalDownloadProgressBar
          localStatus={localStatus}
          localProgress={localProgress}
          localProgressFile={localProgressFile}
        />
      )}
    </div>
  )
}
