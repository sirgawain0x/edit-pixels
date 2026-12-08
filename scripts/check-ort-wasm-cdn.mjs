#!/usr/bin/env node
// fallow-ignore-file complexity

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
  'src/shared/utils/ort-wasm-paths.ts',
  'src/shared/utils/ort-wasm-manifest.ts',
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

/** @param {string} source */
function cdnRuntimeUrlIssues(source) {
  if (!CDN_RUNTIME_URL_PATTERN.test(source)) return []
  return ['contains a runtime CDN wasm/mjs URL (jsdelivr, esm.sh, unpkg, or cdnjs)']
}

/** @param {string} relativePath @param {string} source */
function ortHelperImportIssues(relativePath, source) {
  const needsTransformers = usesTransformersRuntime(source)
  const needsKokoro = usesKokoroRuntime(source)
  const needsOrtWeb = usesOnnxRuntimeWebValueImport(source)
  if (!needsTransformers && !needsKokoro && !needsOrtWeb) return []
  if (ALLOWLIST.has(relativePath) || hasOrtHelperUsage(source)) return []

  const packages = []
  if (needsTransformers) packages.push('@huggingface/transformers')
  if (needsKokoro) packages.push('kokoro-js')
  if (needsOrtWeb) packages.push('onnxruntime-web')
  return [
    `imports ${packages.join(', ')} without using src/shared/utils/ort-wasm-paths helpers`,
  ]
}

/** @param {string} filePath */
function checkFile(filePath) {
  const relativePath = normalizePath(path.relative(ROOT, filePath))
  const source = fs.readFileSync(filePath, 'utf8')
  const issues = [...cdnRuntimeUrlIssues(source), ...ortHelperImportIssues(relativePath, source)]
  return issues.map((message) => ({ file: relativePath, message }))
}

/** @type {{ file: string, message: string }[]} */
function collectViolations() {
  if (!fs.existsSync(SRC_DIR)) {
    console.error('[check-ort-wasm-cdn] src directory missing')
    process.exit(1)
  }

  const violations = []
  for (const file of collectSourceFiles(SRC_DIR)) {
    violations.push(...checkFile(file))
  }
  return violations
}

function reportViolations(violations) {
  console.error('[check-ort-wasm-cdn] Found violations:')
  for (const violation of violations) {
    console.error(`  - ${violation.file}: ${violation.message}`)
  }
}

const violations = collectViolations()
if (violations.length > 0) {
  reportViolations(violations)
  process.exit(1)
}

console.log('[check-ort-wasm-cdn] OK')