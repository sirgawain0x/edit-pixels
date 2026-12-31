import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from './lib/mcp-server-core.mjs'

test('MCP render appends the selected extension only when needed', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'pixels-test-render-'))
  context.after(() => rm(directory, { recursive: true, force: true }))

  const video = Buffer.from('rendered video')
  const httpServer = createServer((request, response) => {
    assert.equal(request.url, '/v1/render')
    request.resume()
    response.writeHead(200, { 'Content-Type': 'video/mp4' }).end(video)
  })
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(0, '127.0.0.1', resolve)
  })
  context.after(() => httpServer.close())

  const serviceUrl = `http://127.0.0.1:${httpServer.address().port}`
  const { server } = createMcpServer({ serviceUrl })
  const client = new Client({ name: 'render-test', version: '1.0.0' })
  context.after(async () => {
    await client.close()
    await server.close()
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)

  for (const [requestedName, savedName] of [
    ['clip', 'clip.mp4'],
    ['final.mp4', 'final.mp4'],
    ['preview.MP4', 'preview.MP4'],
    ['version.1', 'version.1.mp4'],
  ]) {
    const result = await client.callTool({
      name: 'pixels_render_project',
      arguments: { projectId: 'example', outputPath: path.join(directory, requestedName) },
    })
    assert.ok(!result.isError, JSON.stringify(result.content))
    const { outputPath } = JSON.parse(result.content[0].text)
    assert.equal(outputPath, path.join(directory, savedName))
    assert.deepEqual(await readFile(outputPath), video)
  }
})
