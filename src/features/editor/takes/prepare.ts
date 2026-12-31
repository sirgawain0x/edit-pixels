import { importClipRenderer, importOutputCleanup } from '../deps/export-contract'
import type { VideoItem } from '@/types/timeline'
import { resolveMediaUrl } from '../deps/media-library'
import { useTimelineStore, useKeyframesStore } from '../deps/timeline-store'
import { useProjectStore } from '../deps/projects'

function geometry(clip: VideoItem, edited: boolean) {
  const project = useProjectStore.getState().currentProject?.metadata
  const width = (edited ? project?.width : clip.sourceWidth) ?? 1280
  const height = (edited ? project?.height : clip.sourceHeight) ?? 720
  const landscape = width > height
  const ratio = width === height ? '1:1' : landscape ? '16:9' : '9:16'
  const resolution = { width: landscape ? 1280 : 720, height: height > width ? 1280 : 720 }

  return { width, height, resolution, ratio }
}
function selection(clip: VideoItem, edited: boolean, fps: number) {
  const start = (clip.sourceStart ?? clip.trimStart ?? 0) / (clip.sourceFps ?? fps)
  const seconds = edited
    ? clip.durationInFrames / fps
    : clip.sourceEnd !== undefined
      ? clip.sourceEnd / (clip.sourceFps ?? fps) - start
      : (clip.durationInFrames * (clip.speed ?? 1)) / fps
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
