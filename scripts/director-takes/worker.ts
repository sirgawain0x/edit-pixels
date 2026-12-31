import { createServer } from 'node:http'
import { z } from 'zod'
import { sweep, work } from '../../api/_takes/worker.js'

// Private Cloud Run service. Cloud Run validates the queue and scheduler OIDC tokens.
const job = z.object({ id: z.uuid(), lineId: z.string().regex(/^\d+-(review|muse|seedance)$/) })
createServer(async (req, res) => {
  if (req.method !== 'POST' || !['/sweep', '/work'].includes(req.url ?? ''))
    return res.writeHead(404).end()
  try {
    if (req.url === '/sweep') await sweep()
    else {
      let data = ''
      for await (const chunk of req) {
        data += chunk
        if (data.length > 1024) return res.writeHead(413).end()
      }
      const input = job.parse(JSON.parse(data))
      await work(input.id, input.lineId)
    }
    res.writeHead(204).end()
  } catch (e) {
    const stale = e instanceof Error && e.message === 'stale task'
    if (!stale) console.error('Director worker failed', e instanceof Error ? e.name : 'error')
    res.writeHead(stale ? 204 : 503).end()
  }
}).listen(Number(process.env.PORT ?? 8080), '0.0.0.0')
