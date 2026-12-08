/**
 * Dedicated Web Worker running on-device Gemma 4 (4-bit ONNX/WebGPU) via
 * `@huggingface/transformers` + `onnxruntime-web`.
 * Uses `AutoProcessor` + `Gemma4ForConditionalGeneration` (matching Pixels'
 * proven `gemma-scene-worker.ts` loader) so weights share Browser CacheStorage.
 */

import {
  AutoProcessor,
  env,
  Gemma4ForConditionalGeneration,
  InterruptableStoppingCriteria,
  TextStreamer,
} from '@huggingface/transformers'
import { configureTransformersOrtWasmPaths } from '@/shared/utils/ort-wasm-paths'
import type { LocalGemmaWorkerRequest, LocalGemmaWorkerResponse } from './local-gemma-types'

env.useBrowserCache = true
env.allowLocalModels = false
configureTransformersOrtWasmPaths(env)

interface ProgressPayload {
  status?: string
  file?: string
  progress?: number
  loaded?: number
  total?: number
}

let loadedModelId: string | null = null
let processorPromise: Promise<Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>> | null =
  null
let modelPromise: Promise<
  Awaited<ReturnType<typeof Gemma4ForConditionalGeneration.from_pretrained>>
> | null = null
let activeStoppingCriteria: InterruptableStoppingCriteria | null = null
let activeRequestId: string | null = null

function post(message: LocalGemmaWorkerResponse): void {
  self.postMessage(message)
}

async function ensureModelLoaded(modelId: string, requestId: string) {
  if (loadedModelId !== modelId || !processorPromise || !modelPromise) {
    loadedModelId = modelId

    const progressCallback = (info: ProgressPayload) => {
      const pct =
        typeof info.progress === 'number' && Number.isFinite(info.progress)
          ? Math.max(0, Math.min(100, Math.round(info.progress)))
          : info.total && info.loaded
            ? Math.max(0, Math.min(100, Math.round((info.loaded / info.total) * 100)))
            : 0
      const status =
        info.status === 'ready'
          ? 'ready'
          : info.status === 'progress' || info.status === 'download'
            ? 'downloading'
            : 'loading'
      post({
        type: 'progress',
        requestId,
        status,
        progress: pct,
        file: info.file,
      })
    }

    post({ type: 'progress', requestId, status: 'downloading', progress: 0 })

    processorPromise = AutoProcessor.from_pretrained(modelId, {
      progress_callback: progressCallback,
    })
    modelPromise = Gemma4ForConditionalGeneration.from_pretrained(modelId, {
      dtype: 'q4f16',
      device: 'webgpu',
      progress_callback: progressCallback,
    })
  }

  try {
    const [processor, model] = await Promise.all([processorPromise, modelPromise])
    post({ type: 'progress', requestId, status: 'ready', progress: 100 })
    return { processor, model }
  } catch (error) {
    loadedModelId = null
    processorPromise = null
    modelPromise = null
    throw error
  }
}

async function handleGenerate(
  request: Extract<LocalGemmaWorkerRequest, { type: 'generate' }>,
): Promise<void> {
  const { requestId, modelId, messages, maxNewTokens = 768 } = request
  activeRequestId = requestId
  const stoppingCriteria = new InterruptableStoppingCriteria()
  activeStoppingCriteria = stoppingCriteria

  try {
    const { processor, model } = await ensureModelLoaded(modelId, requestId)

    if (stoppingCriteria.interrupted) {
      post({ type: 'done', requestId, text: '' })
      return
    }

    post({ type: 'progress', requestId, status: 'generating', progress: 100 })

    const chatTemplateOptions = {
      enable_thinking: false,
      add_generation_prompt: true,
    } as Parameters<typeof processor.apply_chat_template>[1]
    const prompt = processor.apply_chat_template(messages, chatTemplateOptions)

    const inputs = await processor(prompt, null, null, {
      add_special_tokens: false,
    })

    let accumulated = ''
    const tokenizer = processor.tokenizer
    if (!tokenizer) {
      throw new Error('Gemma 4 processor is missing a tokenizer.')
    }
    const streamer = new TextStreamer(tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (chunk: string) => {
        if (!chunk) return
        accumulated += chunk
        post({ type: 'token', requestId, text: chunk })
      },
    })

    await model.generate({
      ...(inputs as Record<string, unknown>),
      max_new_tokens: maxNewTokens,
      do_sample: true,
      temperature: 0.7,
      top_p: 0.9,
      streamer,
      stopping_criteria: [stoppingCriteria],
    })

    post({ type: 'done', requestId, text: accumulated })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Local Gemma WebGPU inference failed.'
    post({ type: 'error', requestId, message })
  } finally {
    if (activeRequestId === requestId) {
      activeRequestId = null
      activeStoppingCriteria = null
    }
  }
}

async function handlePreload(
  request: Extract<LocalGemmaWorkerRequest, { type: 'preload' }>,
): Promise<void> {
  const { requestId, modelId } = request
  try {
    await ensureModelLoaded(modelId, requestId)
    post({ type: 'done', requestId, text: '' })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to download Gemma 4 weights.'
    post({ type: 'error', requestId, message })
  }
}

self.onmessage = (event: MessageEvent<LocalGemmaWorkerRequest>) => {
  const message = event.data
  if (message.type === 'abort') {
    if (activeRequestId === message.requestId && activeStoppingCriteria) {
      activeStoppingCriteria.interrupt()
    }
    return
  }

  if (message.type === 'preload') {
    void handlePreload(message)
    return
  }

  if (message.type === 'generate') {
    void handleGenerate(message)
  }
}
