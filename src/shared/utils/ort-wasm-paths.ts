import { ORT_WASM_CONSUMER_VERSION, type OrtWasmConsumer } from './ort-wasm-manifest'

/**
 * Public URL prefix for a consumer's pinned onnxruntime-web wasm/mjs glue.
 * Assets are synced to `public/vendor/ort/<version>/` by `scripts/sync-onnxruntime-web-assets.mjs`.
 */
export function getOrtWasmPublicPath(consumer: OrtWasmConsumer): string {
  const version = ORT_WASM_CONSUMER_VERSION[consumer]
  return `/vendor/ort/${version}/`
}

type OrtWasmPathsTarget = {
  wasmPaths?: unknown
}

/** Point transformers.js at the same-origin ORT build that matches its nested dependency. */
export function configureTransformersOrtWasmPaths(
  transformersEnv: {
    backends?: {
      onnx?: {
        wasm?: OrtWasmPathsTarget
      }
    }
  },
  consumer: OrtWasmConsumer = '@huggingface/transformers',
): void {
  const wasm = transformersEnv.backends?.onnx?.wasm
  if (wasm) {
    wasm.wasmPaths = getOrtWasmPublicPath(consumer)
  }
}

/** Configure a directly imported `onnxruntime-web` module (top-level dependency). */
export function applyOrtWebModuleWasmPaths(
  module: { env: { wasm: OrtWasmPathsTarget & { numThreads?: number } } },
  consumer: OrtWasmConsumer = 'onnxruntime-web',
): void {
  module.env.wasm.wasmPaths = getOrtWasmPublicPath(consumer)
}

/** Kokoro re-exports transformers.js `env` backed by its own nested ORT build. */
export function configureKokoroOrtWasmPaths(kokoroEnv: OrtWasmPathsTarget): void {
  kokoroEnv.wasmPaths = getOrtWasmPublicPath('kokoro-js')
}