import { createServer } from 'node:http'
import { z } from 'zod'
import { sweep, work } from '../../api/_takes/worker.js'

// Private Cloud Run service. Cloud Run validates the queue and scheduler OIDC tokens.
const job = z.object({ id: z.uuid(), lineId: z.string().regex(/^\d+-(review|muse|seedance)$/) })
async function parseJob(req: import('node:http').IncomingMessage) {
  let data = ''
  for await (const chunk of req) {
    data += chunk
    if (data.length > 1024) return null
  }
  return job.parse(JSON.parse(data))
}
function isTask(req: import('node:http').IncomingMessage) {
  return req.method === 'POST' && ['/sweep', '/work'].includes(req.url ?? '')
}
async function handle(req: import('node:http').IncomingMessage) {
  if (req.url === '/sweep') {
    await sweep()
    return 204
  }
  const input = await parseJob(req)
  if (!input) return 413
  await work(input.id, input.lineId)
  return 204
}
createServer(async (req, res) => {
  if (!isTask(req)) return res.writeHead(404).end()
  try {
    res.writeHead(await handle(req)).end()
  } catch (e) {
    res.writeHead(errorStatus(e)).end()
  }
}).listen(Number(process.env.PORT ?? 8080), '0.0.0.0')

function errorStatus(e: unknown) {
  if (e instanceof Error && e.message === 'stale task') return 204
  console.error('Director worker failed', e instanceof Error ? e.name : 'error')
  return 503
}
