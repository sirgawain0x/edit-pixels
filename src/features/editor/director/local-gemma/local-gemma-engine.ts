/**
 * Main-thread bridge for on-device Local Draft Gemma (WebGPU Web Worker).
 */

import LocalGemmaWorker from './local-gemma.worker.ts?worker'
import type {
  LocalGemmaChatTurn,
  LocalGemmaProgress,
  LocalGemmaWorkerRequest,
  LocalGemmaWorkerResponse,
} from './local-gemma-types'

const DEFAULT_LOCAL_GEMMA_MODEL_ID = 'onnx-community/gemma-4-E4B-it-ONNX'
const TRANSFORMERS_CACHE_NAME = 'transformers-cache'

function getLocalGemmaModelId(): string {
  const configured = import.meta.env.VITE_LOCAL_GEMMA_MODEL_ID?.trim()
  return configured || DEFAULT_LOCAL_GEMMA_MODEL_ID
}

/**
 * Check browser CacheStorage (`transformers-cache`) to see if Gemma 4 ONNX
 * weights are already downloaded on this device so returning users skip the
 * first-time download banner.
 */
export async function isLocalGemmaCached(modelId = getLocalGemmaModelId()): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    const exists = await caches.has(TRANSFORMERS_CACHE_NAME)
    if (!exists) return false
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME)
    const requests = await cache.keys()
    const needle = modelId.toLowerCase()
    return requests.some((req) => {
      const url = req.url.toLowerCase()
      return url.includes(needle) && (url.includes('.onnx') || url.includes('decoder_model'))
    })
  } catch {
    return false
  }
}

export interface LocalGemmaSupport {
  supported: boolean
  reason?: string
}

export function detectLocalGemmaSupport(
  env: { hasGpu?: boolean; hasWorker?: boolean } = {},
): LocalGemmaSupport {
  const hasWorker = env.hasWorker ?? typeof Worker !== 'undefined'
  if (!hasWorker) {
    return {
      supported: false,
      reason: 'Web Workers are unavailable in this browser. Switch to Cloud Pro.',
    }
  }

  const hasGpu =
    env.hasGpu ?? (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu != null)
  if (!hasGpu) {
    return {
      supported: false,
      reason:
        'WebGPU is unavailable in this browser. Use Chrome/Edge with WebGPU or switch to Cloud Pro.',
    }
  }

  return { supported: true }
}

export interface LocalGemmaWorkerLike {
  postMessage: (message: LocalGemmaWorkerRequest) => void
  addEventListener: (
    type: 'message' | 'error',
    listener: (event: MessageEvent<LocalGemmaWorkerResponse> | ErrorEvent) => void,
  ) => void
  removeEventListener: (
    type: 'message' | 'error',
    listener: (event: MessageEvent<LocalGemmaWorkerResponse> | ErrorEvent) => void,
  ) => void
  terminate: () => void
}

let sharedWorker: LocalGemmaWorkerLike | null = null

function getOrCreateWorker(factory?: () => LocalGemmaWorkerLike): LocalGemmaWorkerLike {
  if (factory) return factory()
  if (!sharedWorker) {
    sharedWorker = new LocalGemmaWorker() as unknown as LocalGemmaWorkerLike
  }
  return sharedWorker
}

export interface RunLocalGemmaChatOptions {
  messages: LocalGemmaChatTurn[]
  modelId?: string
  maxNewTokens?: number
  signal?: AbortSignal
  onProgress?: (progress: LocalGemmaProgress) => void
  onToken?: (token: string) => void
  /** Test seam to inject a mock worker. */
  workerFactory?: () => LocalGemmaWorkerLike
}

export interface PreloadLocalGemmaOptions {
  modelId?: string
  onProgress?: (progress: LocalGemmaProgress) => void
  workerFactory?: () => LocalGemmaWorkerLike
}

export async function preloadLocalGemmaModel(
  options: PreloadLocalGemmaOptions = {},
): Promise<void> {
  await requestLocalGemma({ type: 'preload' }, options)
}

export function runLocalGemmaChat(options: RunLocalGemmaChatOptions): Promise<string> {
  return requestLocalGemma(
    {
      type: 'generate',
      messages: options.messages,
      maxNewTokens: options.maxNewTokens,
    },
    options,
  )
}

function requestLocalGemma(
  request:
    | { type: 'preload' }
    | { type: 'generate'; messages: LocalGemmaChatTurn[]; maxNewTokens?: number },
  options: PreloadLocalGemmaOptions & Pick<RunLocalGemmaChatOptions, 'signal' | 'onToken'>,
): Promise<string> {
  const support = options.workerFactory ? { supported: true } : detectLocalGemmaSupport()
  if (!support.supported) {
    return Promise.reject(new Error(support.reason ?? 'Local Gemma is unavailable.'))
  }

  const worker = getOrCreateWorker(options.workerFactory)
  const requestId = crypto.randomUUID()
  const modelId = options.modelId ?? getLocalGemmaModelId()

  return new Promise<string>((resolve, reject) => {
    let accumulated = ''

    const cleanup = () => {
      worker.removeEventListener('message', onMessage)
      worker.removeEventListener('error', onError)
      options.signal?.removeEventListener('abort', onAbort)
    }

    const onAbort = () => {
      cleanup()
      worker.postMessage({ type: 'abort', requestId })
      resolve(accumulated)
    }

    const onError = (event: MessageEvent<LocalGemmaWorkerResponse> | ErrorEvent) => {
      cleanup()
      const msg =
        'message' in event && event.message ? event.message : 'Local Gemma worker crashed.'
      reject(new Error(msg))
    }

    const handleUpdate = (
      payload: Extract<LocalGemmaWorkerResponse, { type: 'progress' | 'token' }>,
    ) => {
      if (payload.type === 'token') {
        accumulated += payload.text
        options.onToken?.(payload.text)
        return
      }
      options.onProgress?.({
        status: payload.status,
        progress: payload.progress,
        file: payload.file,
        transfer: payload.transfer,
      })
    }

    const handleCompletion = (
      payload: Extract<LocalGemmaWorkerResponse, { type: 'done' | 'error' }>,
    ) => {
      cleanup()
      if (payload.type === 'error') {
        reject(new Error(payload.message))
        return
      }
      resolve(payload.text || accumulated)
    }

    const onMessage = (event: MessageEvent<LocalGemmaWorkerResponse> | ErrorEvent) => {
      if (!('data' in event)) return
      const { data: payload } = event
      if (payload?.requestId !== requestId) return

      if (payload.type === 'progress' || payload.type === 'token') {
        handleUpdate(payload)
        return
      }
      handleCompletion(payload)
    }

    if (options.signal?.aborted) {
      resolve('')
      return
    }

    worker.addEventListener('message', onMessage)
    worker.addEventListener('error', onError)
    options.signal?.addEventListener('abort', onAbort, { once: true })

    worker.postMessage({ ...request, requestId, modelId })
  })
}
