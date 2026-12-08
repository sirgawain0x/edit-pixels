import { describe, expect, it } from 'vitest'
import {
  ORT_WASM_CONSUMER_VERSION,
  ORT_WASM_VERSIONS,
  type OrtWasmVersion,
} from './ort-wasm-manifest'
import { getOrtWasmPublicPath } from './ort-wasm-paths'

describe('ort wasm paths', () => {
  it('maps each consumer to a synced onnxruntime-web version directory', () => {
    for (const version of Object.values(ORT_WASM_CONSUMER_VERSION)) {
      expect(ORT_WASM_VERSIONS).toContain(version)
    }

    const sampleVersion: OrtWasmVersion = ORT_WASM_VERSIONS[0]
    expect(getOrtWasmPublicPath('onnxruntime-web')).toBe(
      `/vendor/ort/${ORT_WASM_CONSUMER_VERSION['onnxruntime-web']}/`,
    )
    expect(sampleVersion.length).toBeGreaterThan(0)
  })
})