/**
 * Media source bytes in the workspace folder.
 *
 * Stored at `media/{id}/{originalFileName}` (sanitized for cross-fs safety),
 * preserving the user-visible filename so the workspace folder is
 * intelligible when browsed on disk. Legacy `media/{id}/source.{ext}`
 * files written before this change are still picked up by read, so existing
 * workspaces keep working without migration.
 *
 * This is the bridge that makes media visible across origins: OPFS and
 * `FileSystemFileHandle` are both origin-scoped, but files inside the
 * user-picked workspace folder are shared by every origin that picks the
 * same physical folder. The lazy-mirror in `getMediaFile` populates this
 * on first read, so existing media converges naturally.
 */

import { createLogger } from '@/shared/logging/logger'

import { requireWorkspaceRoot } from './root'
import { listDirectory, readBlob, readJson, writeBlob } from './fs-primitives'
import {
  mediaDir,
  mediaMetadataPath,
  mediaSourceByFileName,
  sanitizeWorkspaceFileName,
} from './paths'

const logger = createLogger('WorkspaceFS:MediaSource')

/** Reserved media/{id}/* filenames that are NOT the source blob. */
const NON_SOURCE_NAMES = new Set([
  'metadata.json',
  'thumbnail.jpg',
  'thumbnail.meta.json',
  'source.link.json',
  'cache',
  'metadata.json.tmp',
])

const SYSTEM_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])

// On external drives macOS can create a 4 KB AppleDouble file beside each
// original. These have the same extension but contain no playable media.
function isSourceName(name: string): boolean {
  return (
    !name.startsWith('._') &&
    !name.endsWith('.crswap') &&
    !NON_SOURCE_NAMES.has(name) &&
    !SYSTEM_FILES.has(name.toLowerCase())
  )
}

// Avoid overwriting thumbnail.jpg on case-insensitive drives. Existing
// Thumbnail.JPG originals on case-sensitive drives remain valid sources.
function storedSourceName(fileName: string): string {
  const name = sanitizeWorkspaceFileName(fileName)
  return NON_SOURCE_NAMES.has(name.toLowerCase())
    ? sanitizeWorkspaceFileName('original-' + name)
    : name
}

/** Find original media without relying on the order of directory entries. */
async function findSourceSegments(
  root: FileSystemDirectoryHandle,
  mediaId: string,
): Promise<string[] | null> {
  const entries = await listDirectory(root, mediaDir(mediaId))
  const sources = entries.filter((entry) => entry.kind === 'file' && isSourceName(entry.name))
  if (sources.length === 0) return null
  if (sources.length === 1) return [...mediaDir(mediaId), sources[0]!.name]

  // Only read metadata when more than one candidate remains. A lone renamed
  // original or legacy source.{ext} stays readable without an extra disk read.
  const metadata = await readJson<{ fileName?: string }>(root, mediaMetadataPath(mediaId))
  const expected = metadata?.fileName && storedSourceName(metadata.fileName)
  sources.sort((a, b) => a.name.localeCompare(b.name))
  const original = sources.find((entry) => entry.name === expected)
  const previous = sources.find((entry) => entry.name === metadata?.fileName)
  const legacy = sources.find((entry) => /^source\.[^.]+$/i.test(entry.name))
  const selected = original ?? previous ?? legacy ?? sources[0]!
  return [...mediaDir(mediaId), selected.name]
}

/**
 * Read media source bytes from the workspace folder.
 * Returns null when the source file doesn't exist yet (e.g. a media record
 * imported on another origin that hasn't been mirrored yet).
 */
export async function readMediaSource(mediaId: string): Promise<Blob | null> {
  const root = requireWorkspaceRoot()
  try {
    const segments = await findSourceSegments(root, mediaId)
    if (!segments) return null
    return await readBlob(root, segments)
  } catch (error) {
    logger.warn(`readMediaSource(${mediaId}) failed`, error)
    return null
  }
}

export async function hasMediaSource(mediaId: string): Promise<boolean> {
  const root = requireWorkspaceRoot()
  const segments = await findSourceSegments(root, mediaId)
  return segments !== null
}

/**
 * Write media source bytes to the workspace folder using the original
 * filename (sanitized for cross-fs safety). Idempotent: re-calling for a
 * media that already has any source file in its dir — including a legacy
 * `source.{ext}` file from earlier versions — is a no-op.
 *
 * The blob is streamed straight to disk via `createWritable` (see writeBlob),
 * so this does not buffer the whole file into JS memory — safe for large
 * copy-mode imports.
 *
 * By default a failure is swallowed and logged (background-mirror semantics
 * used by the lazy mirror-on-read). Pass `{ strict: true }` when this write is
 * the durable primary store for the media so the caller can roll the import
 * back on failure.
 */
export async function writeMediaSource(
  mediaId: string,
  blob: Blob,
  fileName: string | undefined,
  options?: { strict?: boolean },
): Promise<void> {
  const root = requireWorkspaceRoot()
  try {
    // Already have a source file here (new layout or legacy) — don't write a
    // second one under a different name.
    if (await findSourceSegments(root, mediaId)) return

    const path = mediaSourceByFileName(mediaId, storedSourceName(fileName ?? 'source.bin'))
    await writeBlob(root, path, blob)
    logger.info(
      `Wrote media source to workspace: ${mediaId} (${path[path.length - 1]}, ${blob.size} bytes)`,
    )
  } catch (error) {
    logger.warn(`writeMediaSource(${mediaId}) failed`, error)
    if (options?.strict) throw error
  }
}
