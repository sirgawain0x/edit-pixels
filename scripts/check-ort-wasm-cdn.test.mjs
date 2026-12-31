import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const CHECK_SCRIPT = path.join(ROOT, 'scripts', 'check-ort-wasm-cdn.mjs')

test('check-ort-wasm-cdn passes on the repository src tree', () => {
  const result = spawnSync(process.execPath, [CHECK_SCRIPT], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

test('check-ort-wasm-cdn flags CDN wasm URLs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ort-wasm-cdn-check-'))
  const srcDir = path.join(dir, 'src')
  fs.mkdirSync(srcDir, { recursive: true })
  fs.writeFileSync(
    path.join(srcDir, 'bad.ts'),
    "export const x = 'https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/'",
    'utf8',
  )

  const result = spawnSync(process.execPath, [CHECK_SCRIPT], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr + result.stdout, /CDN wasm\/mjs URL/)
})