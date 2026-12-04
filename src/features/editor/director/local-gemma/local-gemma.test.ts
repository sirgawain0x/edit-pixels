import { afterEach, describe, expect, it, vi } from 'vitest'
import { findStoryboardShotsFromMessages } from '../../seedance/parse-storyboard-shots'
import { useDirectorStore } from '../director-store'
import {
  detectLocalGemmaSupport,
  runLocalGemmaChat,
  type LocalGemmaWorkerLike,
} from './local-gemma-engine'
import { buildLocalDraftMessages, buildLocalDraftSystemPrompt } from './local-gemma-prompts'
import type { LocalGemmaWorkerRequest, LocalGemmaWorkerResponse } from './local-gemma-types'

class FakeLocalGemmaWorker implements LocalGemmaWorkerLike {
  readonly sent: LocalGemmaWorkerRequest[] = []
  private readonly messageListeners = new Set<
    (event: MessageEvent<LocalGemmaWorkerResponse> | ErrorEvent) => void
  >()
  private readonly errorListeners = new Set<
    (event: MessageEvent<LocalGemmaWorkerResponse> | ErrorEvent) => void
  >()
  onRequest?: (req: LocalGemmaWorkerRequest, worker: FakeLocalGemmaWorker) => void

  postMessage(message: LocalGemmaWorkerRequest): void {
    this.sent.push(message)
    this.onRequest?.(message, this)
  }

  emit(payload: LocalGemmaWorkerResponse): void {
    const event = { data: payload } as MessageEvent<LocalGemmaWorkerResponse>
    for (const listener of this.messageListeners) {
      listener(event)
    }
  }

  addEventListener(
    type: 'message' | 'error',
    listener: (event: MessageEvent<LocalGemmaWorkerResponse> | ErrorEvent) => void,
  ): void {
    if (type === 'message') this.messageListeners.add(listener)
    else this.errorListeners.add(listener)
  }

  removeEventListener(
    type: 'message' | 'error',
    listener: (event: MessageEvent<LocalGemmaWorkerResponse> | ErrorEvent) => void,
  ): void {
    if (type === 'message') this.messageListeners.delete(listener)
    else this.errorListeners.delete(listener)
  }

  terminate(): void {
    this.messageListeners.clear()
    this.errorListeners.clear()
  }
}

describe('detectLocalGemmaSupport', () => {
  it('returns supported when both WebGPU and Worker exist', () => {
    expect(detectLocalGemmaSupport({ hasGpu: true, hasWorker: true })).toEqual({ supported: true })
  })

  it('reports unsupported with guidance when WebGPU is missing', () => {
    const result = detectLocalGemmaSupport({ hasGpu: false, hasWorker: true })
    expect(result.supported).toBe(false)
    expect(result.reason).toMatch(/WebGPU/i)
  })
})

describe('buildLocalDraftPrompts', () => {
  it('includes timeline duration context when audio is present', () => {
    const prompt = buildLocalDraftSystemPrompt({
      audioDurationSeconds: 155,
      audioName: 'midnight-drive.mp3',
    })
    expect(prompt).toContain('2:35')
    expect(prompt).toContain('midnight-drive.mp3')
    expect(prompt).toContain('#### Scene 1:')
  })

  it('keeps at most 6 recent history turns before the new prompt', () => {
    const history = Array.from({ length: 10 }, (_, idx) => ({
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `turn-${idx}`,
    }))
    const messages = buildLocalDraftMessages(history, 'New brief')
    // 1 system + 6 history + 1 user
    expect(messages).toHaveLength(8)
    expect(messages[0]?.role).toBe('system')
    expect(messages[1]?.content).toBe('turn-4')
    expect(messages[7]).toEqual({ role: 'user', content: 'New brief' })
  })
})

describe('Local Gemma worker requests', () => {
  afterEach(() => {
    useDirectorStore.setState(useDirectorStore.getInitialState())
  })

  it('routes concurrent preload and chat responses by request ID', async () => {
    const worker = new FakeLocalGemmaWorker()
    const workerFactory = () => worker
    const onChatProgress = vi.fn()
    const preload = useDirectorStore.getState().preloadLocal({ workerFactory })
    const chat = runLocalGemmaChat({
      messages: [{ role: 'user', content: 'Draft' }],
      workerFactory,
      onProgress: onChatProgress,
    })
    const [preloadRequest, chatRequest] = worker.sent
    if (!preloadRequest || !chatRequest) throw new Error('Expected both worker requests')

    const progress = { status: 'downloading', progress: 50, file: 'model.onnx' } as const
    const progressMessage = {
      type: 'progress',
      requestId: preloadRequest.requestId,
      ...progress,
    } as const
    worker.emit(progressMessage)
    expect(useDirectorStore.getState()).toMatchObject({
      localStatus: progress.status,
      localProgress: progress.progress,
      localProgressFile: progress.file,
    })
    worker.emit({ type: 'error', requestId: chatRequest.requestId, message: 'Generation failed' })
    await expect(chat).rejects.toThrow('Generation failed')

    worker.emit({ type: 'done', requestId: preloadRequest.requestId, text: '' })
    await expect(preload).resolves.toBeUndefined()
    worker.emit(progressMessage)
    expect(useDirectorStore.getState()).toMatchObject({
      localStatus: 'ready',
      localCached: true,
      localProgress: 100,
    })
    expect(onChatProgress).not.toHaveBeenCalled()
  })
})

describe('Local Draft Director store & CRTVAI batch handoff', () => {
  afterEach(() => {
    useDirectorStore.getState().clearChat()
    useDirectorStore.getState().setMode('cloud')
  })

  it('streams local Gemma storyboard into messages that parse for DirectorBatchPanel', async () => {
    const fakeWorker = new FakeLocalGemmaWorker()
    const storyboardReply = [
      '#### Scene 1: Neon Alley Opening',
      '- **timestamp_start**: 00:00',
      '- **timestamp_end**: 00:06',
      '- **camera_movement**: slow dolly push-in',
      '- **lighting**: cyan and magenta rain reflections',
      '- **visual_prompt**: Rain-soaked neon alley at midnight, silhouette walking toward camera, 35mm anamorphic 16:9',
      '',
      '#### Scene 2: Rooftop Skyline',
      '- **timestamp_start**: 00:06',
      '- **timestamp_end**: 00:12',
      '- **camera_movement**: sweeping drone pull-back',
      '- **lighting**: electric violet horizon glow',
      '- **visual_prompt**: Artist standing on wet rooftop overlooking cyberpunk skyline, wind in coat, 16:9',
    ].join('\n')

    fakeWorker.onRequest = (req, worker) => {
      if (req.type !== 'generate') return
      queueMicrotask(() => {
        worker.emit({
          type: 'progress',
          requestId: req.requestId,
          status: 'downloading',
          progress: 50,
          file: 'model_q4f16.onnx',
        })
        worker.emit({
          type: 'token',
          requestId: req.requestId,
          text: storyboardReply.slice(0, 60),
        })
        worker.emit({
          type: 'token',
          requestId: req.requestId,
          text: storyboardReply.slice(60),
        })
        worker.emit({
          type: 'done',
          requestId: req.requestId,
          text: storyboardReply,
        })
      })
    }

    useDirectorStore.getState().setMode('local')
    await useDirectorStore.getState().submitLocal('Storyboard a neon synthwave opener', {
      audioDurationSeconds: 120,
      workerFactory: () => fakeWorker,
    })

    const state = useDirectorStore.getState()
    expect(state.phase).toBe('idle')
    expect(state.localStatus).toBe('ready')
    expect(state.messages).toHaveLength(2)
    expect(state.messages[1]).toMatchObject({
      role: 'assistant',
      source: 'local',
    })

    // Verify seamless handoff to paid CRTVAI DirectorBatchPanel parser
    const shots = findStoryboardShotsFromMessages(state.messages)
    expect(shots).not.toBeNull()
    expect(shots).toHaveLength(2)
    expect(shots?.[0]?.prompt).toContain('Rain-soaked neon alley')
    expect(shots?.[1]?.prompt).toContain('wet rooftop')
  })

  it('sends abort to worker when cancelled mid-generation', async () => {
    const fakeWorker = new FakeLocalGemmaWorker()
    const controller = new AbortController()

    fakeWorker.onRequest = (req, worker) => {
      if (req.type !== 'generate') return
      queueMicrotask(() => {
        worker.emit({ type: 'token', requestId: req.requestId, text: 'Partial draft' })
        controller.abort()
      })
    }

    const result = await runLocalGemmaChat({
      messages: [{ role: 'user', content: 'Draft' }],
      signal: controller.signal,
      workerFactory: () => fakeWorker,
    })

    expect(result).toBe('Partial draft')
    expect(fakeWorker.sent.some((msg) => msg.type === 'abort')).toBe(true)
  })
})
