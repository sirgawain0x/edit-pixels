import type { LocalGemmaProgress } from './local-gemma-types'

interface DownloadEvent {
  status?: string
  file?: string
  loaded?: number
  total?: number
}

function isPositiveFinite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}

function sumFileBytes(files: Map<string, number>, file: string, loaded: number) {
  files.set(file, Math.max(loaded, files.get(file) ?? 0))
  let total = 0
  for (const value of files.values()) total += value
  return total
}

function computeExpectedSize(aggregate: boolean, total: number | undefined, bytes: number) {
  return aggregate && isPositiveFinite(total) && total >= bytes ? total : undefined
}

function shouldEmit(bytes: number, lastBytes: number, complete: boolean, elapsedMs: number) {
  if (bytes < lastBytes) return false
  if (complete) return true
  return bytes !== lastBytes && elapsedMs >= 200
}

// Transformers emits both per-file and aggregate events for the same chunk.
export function createDownloadReporter(report: (progress: LocalGemmaProgress) => void) {
  const files = new Map<string, number>()
  let aggregate = false
  let lastUpdate = -Infinity
  let lastBytes = 0

  const resolveBytes = (event: DownloadEvent): number | null => {
    if (!isPositiveFinite(event.loaded)) return null
    if (event.status === 'progress_total') {
      aggregate = true
      return event.loaded
    }
    if (!aggregate && event.status === 'progress' && event.file) {
      // Metadata lookup can fail. Count bytes without guessing a percentage.
      return sumFileBytes(files, event.file, event.loaded)
    }
    return null
  }

  return (event: DownloadEvent) => {
    const bytes = resolveBytes(event)
    if (bytes === null) return
    const size = computeExpectedSize(aggregate, event.total, bytes)
    const complete = size === bytes
    const now = performance.now()
    if (!shouldEmit(bytes, lastBytes, complete, now - lastUpdate)) return
    lastBytes = bytes
    lastUpdate = now
    report({
      status: complete ? 'loading' : 'downloading',
      progress: size ? Math.floor((bytes / size) * 100) : 0,
      transfer: { bytes, size },
    })
  }
}
