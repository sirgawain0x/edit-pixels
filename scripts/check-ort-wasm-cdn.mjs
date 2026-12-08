#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { collectSourceFiles, normalizePath } from './feature-import-utils.mjs'

const ROOT = process.cwd()
const SRC_DIR = path.join(ROOT, 'src')

const CDN_RUNTIME_URL_PATTERN =
  /https?:\/\/[^'"\s]*(?:cdn\.jsdelivr\.net|esm\.sh|unpkg\.com|cdnjs\.cloudflare\.com)/i

const ORT_HELPER_MARKERS = [
  'configureTransformersOrtWasmPaths',
  'applyOrtWebModuleWasmPaths',
  'configureKokoroOrtWasmPaths',
  'getOrtWasmPublicPath',
]

const ALLOWLIST = new Set([
  'src/lib/ort-wasm-paths.ts',
  'src/lib/ort-wasm-manifest.ts',
  'src/shared/utils/ort-runtime.ts',
])

/** @param {string} source */
function hasOrtHelperUsage(source) {
  return ORT_HELPER_MARKERS.some((marker) => source.includes(marker))
}

/** @param {string} source */
function usesTransformersRuntime(source) {
  return (
    /from\s+['"]@huggingface\/transformers['"]/.test(source) ||
    /import\s*\(\s*['"]@huggingface\/transformers['"]\s*\)/.test(source)
  )
}

/** @param {string} source */
function usesKokoroRuntime(source) {
  return (
    /from\s+['"]kokoro-js['"]/.test(source) ||
    /import\s*\(\s*['"]kokoro-js['"]\s*\)/.test(source)
  )
}

/** @param {string} source */
function usesOnnxRuntimeWebValueImport(source) {
  return (
    /from\s+['"]onnxruntime-web['"]/.test(source) ||
    /import\s*\(\s*['"]onnxruntime-web['"]\s*\)/.test(source)
  )
}

/** @param {string} filePath */
function checkFile(filePath) {
  const relativePath = normalizePath(path.relative(ROOT, filePath))
  const source = fs.readFileSync(filePath, 'utf8')
  /** @type {string[]} */
  const issues = []

  if (CDN_RUNTIME_URL_PATTERN.test(source)) {
    issues.push('contains a runtime CDN wasm/mjs URL (jsdelivr, esm.sh, unpkg, or cdnjs)')
  }

  const needsTransformers = usesTransformersRuntime(source)
  const needsKokoro = usesKokoroRuntime(source)
  const needsOrtWeb = usesOnnxRuntimeWebValueImport(source)

  if ((needsTransformers || needsKokoro || needsOrtWeb) && !ALLOWLIST.has(relativePath)) {
    if (!hasOrtHelperUsage(source)) {
      const packages = []
      if (needsTransformers) packages.push('@huggingface/transformers')
      if (needsKokoro) packages.push('kokoro-js')
      if (needsOrtWeb) packages.push('onnxruntime-web')
      issues.push(`imports ${packages.join(', ')} without using src/lib/ort-wasm-paths helpers`)
    }
  }

  return issues.map((message) => ({ file: relativePath, message }))
}

function main() {
  if (!fs.existsSync(SRC_DIR)) {
    console.error('[check-ort-wasm-cdn] src directory missing')
    process.exit(1)
  }

  /** @type {{ file: string, message: string }[]} */
  const violations = []
  for (const file of collectSourceFiles(SRC_DIR)) {
    violations.push(...checkFile(file))
  }

  if (violations.length > 0) {
    console.error('[check-ort-wasm-cdn] Found violations:')
    for (const violation of violations) {
      console.error(`  - ${violation.file}: ${violation.message}`)
    }
    process.exit(1)
  }

  console.log('[check-ort-wasm-cdn] OK')
}

main()