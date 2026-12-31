// This script has its own CSP so user-selected URLs can be downloaded with browser CORS.
self.onmessage = async ({ data: url }) => {
  try {
    const protocol = new URL(url).protocol
    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new Error('Only HTTP and HTTPS media URLs are supported.')
    }

    const response = await fetch(url)
    const mimeType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
    const isPage = mimeType.startsWith('text/') || mimeType === 'application/xhtml+xml'

    self.postMessage({
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      url: response.url,
      contentDisposition: response.headers.get('content-disposition'),
      isPage,
      mimeType,
      blob: response.ok && !isPage ? await response.blob() : null,
    })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'Media download failed.' })
  }
}
