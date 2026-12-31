import { it, expect, vi, beforeEach } from 'vitest'
import { assemble, swap } from './placement'
import type { TakeOrder } from '@/types/director-takes'
import type { VideoItem } from '@/types/timeline'
const add = vi.fn()
const update = vi.fn()
const items: VideoItem[] = []
const tracks: unknown[] = []
const state = { items, tracks, fps: 24, addItemsOnNewTracks: add, updateItem: update }
vi.mock('../deps/timeline-store', () => ({ useTimelineStore: { getState: () => state } }))
vi.mock('../deps/media-library', () => ({
  useMediaLibraryStore: {
    getState: () => ({
      currentProjectId: 'p',
      mediaItems: [
        { id: 'm', fps: 24, duration: 6, fileName: 'muse.mp4' },
        { id: 's', fps: 24, duration: 6 },
      ],
    }),
  },
  resolveMediaUrl: async (id: string) => 'blob:' + id,
}))
vi.mock('../deps/timeline-utils', () => ({ createClassicTrack: () => ({ id: 'track' }) }))
vi.mock('../seedance/import-render-to-library', () => ({
  importRenderVideoToLibrary: async (url: string) => ({ mediaId: url }),
}))
vi.mock('../seedance/place-director-batch-on-timeline-helpers', () => ({
  getDirectorBatchAudioContextOrError: () => ({ audioContext: {} }),
  computeBatchShotPlacements: () => [{ shotId: 'a', startFrame: 48, durationInFrames: 96 }],
  buildDirectorBatchVideoItem: (asset: { id: string }) => ({
    id: 'clip',
    type: 'video',
    mediaId: asset.id,
    durationInFrames: 96,
    from: 48,
    trackId: 'track',
  }),
}))
function order(): TakeOrder {
  return {
    id: 'o',
    projectId: 'p',
    state: 'complete',
    created: 1,
    expires: 2,
    applied: '0',
    due: '0',
    scenes: [
      { shotId: 'a', primary: 'seedance', pair: true, ratio: '16:9', prompt: 'test', duration: 4 },
    ],
    lines: [
      { id: 's', shotId: 'a', state: 'ready', service: 'seedance', wei: '1' },
      { id: 'm', shotId: 'a', state: 'ready', service: 'muse', wei: '1' },
      { id: 'r', shotId: 'a', state: 'ready', service: 'review', winner: 'muse', wei: '1' },
    ],
  }
}
beforeEach(() => {
  items.length = 0
  vi.clearAllMocks()
  localStorage.clear()
})
it('places the winner once and preserves the manual swap after reopening', async () => {
  const b = order()
  await assemble(b, { s: 's', m: 'm' }, true)
  const clip = add.mock.calls[0]![0][0]
  expect(clip.mediaId).toBe('m')
  items.push(clip)
  await swap(clip, 'seedance')
  expect(update).toHaveBeenCalledWith('clip', expect.objectContaining({ mediaId: 's' }))
  expect(update.mock.calls[0]![1]).not.toHaveProperty('from')
  await assemble(b, { s: 's', m: 'm' }, true)
  expect(add).toHaveBeenCalledTimes(1)
})
it('uses a timed card even if the entire batch fails', async () => {
  const b = order()
  b.lines.forEach((l) => {
    l.state = 'failed'
  })
  await assemble(b, {}, true)
  expect(add.mock.calls[0]![0][0]).toMatchObject({
    type: 'text',
    from: 48,
    durationInFrames: 96,
    directorTake: { placeholder: true },
  })
})
it('uses the surviving take when review cannot run', async () => {
  const b = order()
  b.lines[1]!.state = 'failed'
  b.lines[2]!.state = 'skipped'
  await assemble(b, { s: 's' }, true)
  expect(add.mock.calls[0]![0][0].mediaId).toBe('s')
})
