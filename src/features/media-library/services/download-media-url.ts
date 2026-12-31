import { MEDIA_URL_IMPORT_WORKER_PATH } from '../../../../content-security-policy.js'

interface MediaUrlDownload {
  ok: boolean
  status: number
  statusText: string
  url: string
  contentDisposition: string | null
  isPage: boolean
  mimeType: string
  blob: Blob | null
}

export async function downloadMediaUrl(url: string): Promise<MediaUrlDownload> {
  const worker = new Worker(MEDIA_URL_IMPORT_WORKER_PATH)
  try {
    return await new Promise<MediaUrlDownload>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<MediaUrlDownload | { error: string }>) => {
        if ('error' in data) reject(new Error(data.error))
        else resolve(data)
      }
      worker.onerror = (event) =>
        reject(new Error(event.message || 'Media download worker failed.'))
      worker.onmessageerror = () => reject(new Error('Could not read the downloaded media.'))
      worker.postMessage(url)
    })
  } finally {
    worker.terminate()
  }
}
