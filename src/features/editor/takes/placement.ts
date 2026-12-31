import type { TimelineItem, VideoItem } from '@/types/timeline'
import { selectedTake, type TakeOrder, type TakeProvider } from '@/types/director-takes'
import { useTimelineStore } from '../deps/timeline-store'
import { resolveMediaUrl, useMediaLibraryStore } from '../deps/media-library'
import { createClassicTrack } from '../deps/timeline-utils'
import { importRenderVideoToLibrary } from '../seedance/import-render-to-library'
import {
  buildDirectorBatchVideoItem,
  computeBatchShotPlacements,
  getDirectorBatchAudioContextOrError,
} from '../seedance/place-director-batch-on-timeline-helpers'

function checkProject(projectId: string) {
  if (useMediaLibraryStore.getState().currentProjectId !== projectId)
    throw new Error('Open the original project to import this order.')
}

async function importTakes(order: TakeOrder, links: Record<string, string>) {
  checkProject(order.projectId)
  const imported = new Map<string, string>()
  for (const line of order.lines) {
    if (line.service === 'review' || line.state !== 'ready') continue
    checkProject(order.projectId)
    const key = 'take:' + order.id + ':' + line.id
    const saved = localStorage.getItem(key)
    const existing = useMediaLibraryStore.getState().mediaItems.find((m) => m.id === saved)
    const url = links[line.id]
    if (!url) throw new Error('Refresh the order to renew download links.')
    const mediaId =
      existing?.id ??
      (await importRenderVideoToLibrary(url, order.projectId, line.service, line.shotId)).mediaId
    localStorage.setItem(key, mediaId)
    imported.set(line.id, mediaId)
  }

  return imported
}
function sceneMedia(
  order: TakeOrder,
  scene: TakeOrder['scenes'][number],
  imported: Map<string, string>,
) {
  const media: Partial<Record<TakeProvider, string>> = {}
  for (const line of order.lines)
    if (line.shotId === scene.shotId && line.service !== 'review' && imported.has(line.id))
      media[line.service] = imported.get(line.id)

  return media
}
export async function assemble(order: TakeOrder, links: Record<string, string>, place: boolean) {
  const imported = await importTakes(order, links)
  if (!place) return
  checkProject(order.projectId)
  const { items, tracks, fps, addItemsOnNewTracks } = useTimelineStore.getState()
  if (items.some((i) => i.directorTake?.orderId === order.id)) return
  const audio = getDirectorBatchAudioContextOrError(items, fps)
  if (!('audioContext' in audio)) throw new Error('Add timeline audio before placing shots.')
  const timings = computeBatchShotPlacements(order.scenes, audio.audioContext)
  const track = createClassicTrack({
    tracks,
    kind: 'video',
    order: 1 + Math.max(0, ...tracks.map((t) => t.order)),
  })
  const clips: TimelineItem[] = []
  for (const scene of order.scenes) {
    const time = timings.find((t) => t.shotId === scene.shotId)
    if (!time) throw new Error('Missing scene timing')
    const choice = selectedTake(scene, order.lines)

    const media = sceneMedia(order, scene, imported)
    const directorTake = { orderId: order.id, shotId: scene.shotId, media, placeholder: !choice }
    if (!choice || choice.service === 'review') {
      clips.push({
        id: crypto.randomUUID(),
        type: 'text',
        text: 'Scene ' + scene.shotId + ' · Awaiting footage',
        color: '#ffffff',
        label: 'Unfinished · ' + scene.shotId,
        trackId: track.id,
        from: time.startFrame,
        durationInFrames: time.durationInFrames,
        directorTake,
      })
      continue
    }
    const asset = useMediaLibraryStore
      .getState()
      .mediaItems.find((m) => m.id === media[choice.service as TakeProvider])
    if (!asset) throw new Error('Take unavailable')
    const clip = buildDirectorBatchVideoItem(
      asset,
      await resolveMediaUrl(asset.id),
      track.id,
      time.startFrame,
      time.durationInFrames,
      fps,
    )
    clips.push({
      ...clip,
      embeddedAudioMuted: true,
      directorTake: { ...directorTake, active: choice.service },
    })
  }
  checkProject(order.projectId)
  const latest = useTimelineStore.getState()
  if (latest.tracks !== tracks || latest.items !== items)
    throw new Error('Timeline changed. Place the takes again.')
  addItemsOnNewTracks(clips, [...tracks, track])
}

export async function swap(clip: VideoItem, provider: TakeProvider) {
  const take = clip.directorTake
  if (!take) return
  if (clip.isReversed || clip.reverseConformKey)
    throw new Error('Preview the alternative in the library before changing a reversed clip.')
  const asset = useMediaLibraryStore
    .getState()
    .mediaItems.find((m) => m.id === take.media[provider])
  if (!asset) throw new Error('Alternative is missing from the media library.')
  const src = await resolveMediaUrl(asset.id)
  const state = useTimelineStore.getState()
  if (
    state.items.find((i) => i.id === clip.id) !== clip ||
    state.tracks.find((t) => t.id === clip.trackId)?.locked
  )
    throw new Error('Clip changed or locked.')
  const old = clip.sourceFps || state.fps
  const fps = asset.fps || state.fps
  const start = Math.round(((clip.sourceStart ?? 0) * fps) / old)
  const end =
    clip.sourceEnd === undefined
      ? start + Math.round((clip.durationInFrames * (clip.speed ?? 1) * fps) / state.fps)
      : Math.round((clip.sourceEnd * fps) / old)
  if (end > Math.round(asset.duration * fps))
    throw new Error('Take too short for this edit. Preview it in the media library.')
  state.updateItem(clip.id, {
    src,
    mediaId: asset.id,
    sourceStart: start,
    sourceEnd: end,
    trimStart: Math.round(((clip.trimStart ?? 0) * fps) / old),
    trimEnd: Math.round(((clip.trimEnd ?? 0) * fps) / old),
    sourceDuration: Math.round(asset.duration * fps),
    sourceFps: fps,
    sourceWidth: asset.width,
    sourceHeight: asset.height,
    label: asset.fileName,
    thumbnailUrl: undefined,
    directorTake: { ...take, active: provider },
  })
}

// Use a separate track so the source remains editable and a baked effect is never applied twice.
export async function placeClipResult(order: TakeOrder, clip: VideoItem) {
  checkProject(order.projectId)
  const scene = order.scenes[0]
  if (!scene?.source || scene.shotId !== clip.id) return
  const choice = selectedTake(scene, order.lines)
  if (!choice) return
  const mediaId = localStorage.getItem('take:' + order.id + ':' + choice.id)
  const asset = useMediaLibraryStore.getState().mediaItems.find((m) => m.id === mediaId)
  if (!asset) throw new Error('Reimport the completed clip from this order.')
  const src = await resolveMediaUrl(asset.id)
  checkProject(order.projectId)
  const { items, tracks, fps, addItemsOnNewTracks } = useTimelineStore.getState()
  if (items.some((item) => item.directorTake?.orderId === order.id))
    throw new Error('This result is already on the timeline.')
  if (items.find((i) => i.id === clip.id) !== clip) throw new Error('Select the source again.')
  const track = createClassicTrack({
    tracks,
    kind: 'video',
    order: 1 + Math.max(0, ...tracks.map((t) => t.order)),
  })
  const extend = scene.source.operation === 'extend'
  const duration = Math.max(1, Math.round(fps * asset.duration))
  const result = buildDirectorBatchVideoItem(
    asset,
    src,
    track.id,
    clip.from + (extend ? clip.durationInFrames : 0),
    extend ? duration : Math.min(duration, clip.durationInFrames),
    fps,
  )
  addItemsOnNewTracks(
    [
      {
        ...result,
        embeddedAudioMuted: true,
        directorTake: {
          orderId: order.id,
          shotId: scene.shotId,
          active: 'muse',
          media: { muse: asset.id },
          placeholder: false,
        },
      },
    ],
    [...tracks, track],
  )
}
