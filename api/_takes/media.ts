import { randomUUID } from 'node:crypto'
import { Input, BlobSource, MP4 } from 'mediabunny'
import { getRedis } from '../_redis-client.js'
import { google } from './store.js'

const bucket = () => process.env.TAKES_BUCKET!
const base = 'https://storage.googleapis.com'
const upload = (name: string) =>
  base +
  '/upload/storage/v1/b/' +
  bucket() +
  '/o?name=' +
  encodeURIComponent(name) +
  '&ifGenerationMatch=0&uploadType='
const uri = (name: string) => base + '/storage/v1/b/' + bucket() + '/o/' + encodeURIComponent(name)
export const gcs = (name: string) => 'gs://' + bucket() + '/' + name
export const inputName = (owner: string, id: string) => 'inputs/' + owner + '/' + id + '.mp4'
export const outputName = (id: string, line: string) => 'renders/' + id + '/' + line + '.mp4'
export async function beginUpload(owner: string, size: number, origin: string) {
  const id = randomUUID()
  const r = await google(upload(inputName(owner, id)) + 'resumable', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Upload-Content-Length': String(size),
      Origin: origin,
    },
    body: JSON.stringify({ contentType: 'video/mp4' }),
  })
  const url = r.headers.get('location')
  if (!url || new URL(url).origin !== base) throw new Error('Invalid session')
  return { url, id }
}
export async function mediaLink(name: string) {
  const redis = await getRedis()
  if (!redis) throw new Error('Media unavailable')
  const token = randomUUID()
  await redis.set('takes:media:' + token, name, { ex: 900 })
  return process.env.TAKES_ORIGIN + '/api/director-takes?media=' + token
}
function copyMediaHeaders(source: Headers) {
  const headers: Record<string, string> = {
    'Cache-Control': 'private, no-store',
    'Content-Type': 'video/mp4',
    'X-Content-Type-Options': 'nosniff',
  }
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    const value = source.get(name)
    if (value) headers[name] = value
  }
  return headers
}
export async function serve(token: string, request?: Request) {
  const name = await (await getRedis())?.get<string>('takes:media:' + token)
  if (!name) return new Response(null, { status: 404 })
  const range = request?.headers.get('range')
  const res = await google(uri(name) + '?alt=media', {
    headers: range ? { Range: range } : undefined,
  })
  const headers = copyMediaHeaders(res.headers)
  const body = request?.method === 'HEAD' ? null : res.body
  return new Response(body, { status: res.status, headers })
}
export async function clean(name: string) {
  await google(uri(name), { method: 'DELETE' })
}
async function inspect(blob: Blob) {
  const file = new Input({ formats: [MP4], source: new BlobSource(blob) })
  try {
    const track = await file.getPrimaryVideoTrack()
    if (!track) throw new Error('Missing video')
    const stats = await track.computePacketStats()
    return {
      seconds: await file.computeDuration(),
      width: track.displayWidth,
      height: track.displayHeight,
      rotation: track.rotation,
      fps: stats.averagePacketRate,
    }
  } finally {
    file.dispose()
  }
}
export async function validateSource(owner: string, id: string, seconds: number, ratio: string) {
  const name = inputName(owner, id)
  const info = await (await google(uri(name))).json()
  if (Number(info.size) > 100_000_000 || info.contentType !== 'video/mp4')
    throw new Error('Invalid upload')
  const meta = await inspect(await (await google(uri(name) + '?alt=media')).blob())
  const [w, h] = ratio.split(':').map(Number)
  if (
    !w ||
    !h ||
    meta.rotation ||
    Math.min(meta.width, meta.height) !== 720 ||
    meta.width * h !== meta.height * w ||
    Math.abs(meta.fps - 24) > 0.05 ||
    Math.abs(meta.seconds - seconds) > 0.045
  )
    throw new Error('Invalid clip format')
}
export async function persist(name: string, response: Response) {
  if (!response.ok) throw new Error('Download failed')
  const blob = await response.blob()
  const meta = await inspect(blob)
  if (!(meta.seconds > 0)) throw new Error('Empty video')
  try {
    await google(upload(name) + 'media', {
      method: 'POST',
      body: blob,
      headers: { 'Content-Type': 'video/mp4' },
    })
  } catch (error) {
    // An earlier worker may have stored the clip before losing its lease.
    const info = await (await google(uri(name))).json()
    if (Number(info.size) !== blob.size) throw error
  }
}
