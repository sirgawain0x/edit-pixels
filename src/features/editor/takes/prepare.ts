import { importClipRenderer, importOutputCleanup } from '../deps/export-contract'
import type { VideoItem } from '@/types/timeline'
import { resolveMediaUrl } from '../deps/media-library'
import { useTimelineStore, useKeyframesStore } from '../deps/timeline-store'
import { useProjectStore } from '../deps/projects'

function targetDimensions(width: number, height: number) {
  if (width === height) return { ratio: '1:1' as const, resolution: { width: 720, height: 720 } }
  if (width > height) return { ratio: '16:9' as const, resolution: { width: 1280, height: 720 } }
  return { ratio: '9:16' as const, resolution: { width: 720, height: 1280 } }
}
function geometry(clip: VideoItem, edited: boolean) {
  const project = useProjectStore.getState().currentProject?.metadata
  const width = (edited ? project?.width : clip.sourceWidth) ?? 1280
  const height = (edited ? project?.height : clip.sourceHeight) ?? 720
  return { width, height, ...targetDimensions(width, height) }
}
function selectionSeconds(clip: VideoItem, edited: boolean, fps: number, start: number) {
  if (edited) return clip.durationInFrames / fps
  if (clip.sourceEnd !== undefined) return clip.sourceEnd / (clip.sourceFps ?? fps) - start
  return (clip.durationInFrames * (clip.speed ?? 1)) / fps
}
function selection(clip: VideoItem, edited: boolean, fps: number) {
  const startFrame = clip.sourceStart ?? clip.trimStart ?? 0
  const start = startFrame / (clip.sourceFps ?? fps)
  const seconds = selectionSeconds(clip, edited, fps, start)
  if (seconds < 4 || seconds > 30) throw new Error('Choose a clip between 4 and 30 seconds.')
  return { start, seconds }
}
export async function prepare(clip: VideoItem, version: 'edited' | 'original') {
  const { fps, tracks } = useTimelineStore.getState()
  const track = tracks.find((t) => t.id === clip.trackId)
  if (!track || !clip.mediaId) throw new Error('Choose a source video.')
  const edited = version === 'edited'

  const { width, height, resolution, ratio } = geometry(clip, edited)
  const { start, seconds } = selection(clip, edited, fps)
  const src = await resolveMediaUrl(clip.mediaId)
  const { Input, BlobSource, ALL_FORMATS, Conversion, Output, Mp4OutputFormat, BufferTarget } =
    await import('mediabunny')
  let blob: Blob
  if (edited) {
    const { renderComposition } = await importClipRenderer()
    const { releaseTemporaryExportOutput } = await importOutputCleanup()
    const result = await renderComposition({
      settings: {
        mode: 'video',
        codec: 'avc',
        container: 'mp4',
        quality: 'high',
        resolution,
        fps,
        smartCopy: false,
      },
      composition: {
        width,
        height,
        fps,
        durationInFrames: clip.durationInFrames,
        keyframes: useKeyframesStore.getState().keyframes.filter((k) => k.itemId === clip.id),
        tracks: [
          {
            ...track,
            muted: true,
            visible: true,
            items: [{ ...clip, src, from: 0, embeddedAudioMuted: true }],
          },
        ],
      },
      onProgress: () => {},
    })
    try {
      blob = new Blob([await result.blob.arrayBuffer()], { type: 'video/mp4' })
    } finally {
      await releaseTemporaryExportOutput(result)
    }
  } else blob = await (await fetch(src)).blob()
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })
  try {
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() })
    const conversion = await Conversion.init({
      input,
      output,
      trim: edited ? undefined : { start, end: start + seconds },
      video: { ...resolution, fit: 'contain', codec: 'avc', frameRate: 24, forceTranscode: true },
      audio: { discard: true },
    })
    if (!conversion.isValid) throw new Error('This browser cannot prepare a 24 fps MP4.')
    await conversion.execute()
    const buffer = output.target.buffer
    if (!buffer || buffer.byteLength > 100000000) throw new Error('Choose a shorter clip.')
    return { blob: new Blob([buffer], { type: 'video/mp4' }), seconds, ratio, version, start }
  } finally {
    input.dispose()
  }
}
