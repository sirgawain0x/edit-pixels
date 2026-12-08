#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WASM_SRC = path.join(ROOT, 'node_modules', 'onnxruntime-web', 'dist')
const WASM_DEST = path.join(ROOT, 'public', 'vendor', 'onnxruntime-web', 'dist')

/** Runtime-fetched ORT wasm backends (pinned to package.json `onnxruntime-web`). */
const RUNTIME_FILE_PATTERN = /^(ort-wasm.*\.(wasm|mjs))$/

function copyOrtWasmAssets() {
  if (!fs.existsSync(WASM_SRC)) {
    console.warn(
      '[sync-onnxruntime-web-assets] onnxruntime-web not installed; skipping WASM copy.',
    )
    return
  }

  fs.mkdirSync(WASM_DEST, { recursive: true })
  for (const entry of fs.readdirSync(WASM_SRC)) {
    if (!RUNTIME_FILE_PATTERN.test(entry)) continue
    fs.copyFileSync(path.join(WASM_SRC, entry), path.join(WASM_DEST, entry))
  }
}

copyOrtWasmAssets()