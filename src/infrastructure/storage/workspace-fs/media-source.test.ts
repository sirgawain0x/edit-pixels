// @vitest-environment node
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { asHandle, createRoot } from './__tests__/in-memory-handle'
import { writeBlob } from './fs-primitives'
import { hasMediaSource, readMediaSource, writeMediaSource } from './media-source'
import { setWorkspaceRoot } from './root'

afterEach(() => setWorkspaceRoot(null))

describe('workspace media on reopen', () => {
  it.each(['logo.png', 'photo.jpeg'])(
    'loads %s even when AppleDouble files come first',
    async (name) => {
      const root = asHandle(createRoot())
      setWorkspaceRoot(root)
      await writeBlob(root, ['media', 'm', '._metadata.json'], 'sidecar')
      await writeBlob(root, ['media', 'm', '._' + name], 'sidecar')
      await writeBlob(root, ['media', 'm', name], 'original')
      setWorkspaceRoot(null)
      setWorkspaceRoot(root)
      expect(await (await readMediaSource('m'))?.text()).toBe('original')
    },
  )

  it('prefers the sanitized saved filename over another file in the folder', async () => {
    const root = asHandle(createRoot())
    setWorkspaceRoot(root)
    await writeBlob(
      root,
      ['media', 'm', 'metadata.json'],
      JSON.stringify({ fileName: 'logo:1.png' }),
    )
    await writeBlob(root, ['media', 'm', 'old.png'], 'old')
    await writeBlob(root, ['media', 'm', 'logo_1.png'], 'chosen')
    expect(await (await readMediaSource('m'))?.text()).toBe('chosen')
  })

  it('does not count metadata as media or let it block a new copy', async () => {
    const root = asHandle(createRoot())
    setWorkspaceRoot(root)
    for (const name of [
      '._logo.png',
      '.DS_Store',
      'metadata.json.tmp',
      'thumbnail.jpg',
      'Thumbs.db',
    ]) {
      await writeBlob(root, ['media', 'm', name], 'metadata')
    }
    expect(await hasMediaSource('m')).toBe(false)
    expect(await readMediaSource('m')).toBeNull()
    await writeMediaSource('m', new Blob(['original']), 'logo.png', { strict: true })
    expect(await (await readMediaSource('m'))?.text()).toBe('original')
  })

  it('preserves a case-sensitive original beside the workspace thumbnail', async () => {
    const root = asHandle(createRoot())
    setWorkspaceRoot(root)
    await writeBlob(root, ['media', 'm', 'thumbnail.jpg'], 'preview')
    await writeBlob(root, ['media', 'm', 'Thumbnail.JPG'], 'original')
    expect(await (await readMediaSource('m'))?.text()).toBe('original')
  })

  it.each(['Thumbnail.JPG', 'thumbnail.jpg'])(
    'keeps an imported %s separate from the preview',
    async (name) => {
      const root = asHandle(createRoot())
      setWorkspaceRoot(root)
      await writeMediaSource('m', new Blob(['original']), name, { strict: true })
      await writeBlob(root, ['media', 'm', 'thumbnail.jpg'], 'preview')
      expect(await (await readMediaSource('m'))?.text()).toBe('original')
    },
  )

  it('still finds a legacy source when the saved filename is absent', async () => {
    const root = asHandle(createRoot())
    setWorkspaceRoot(root)
    await writeBlob(root, ['media', 'm', '._source.png'], 'sidecar')
    await writeBlob(root, ['media', 'm', 'source.png'], 'original')
    expect(await (await readMediaSource('m'))?.text()).toBe('original')
  })
})
