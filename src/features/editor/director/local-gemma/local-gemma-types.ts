/**
 * Types for on-device Local Draft Gemma inference in Pixels Web (WebGPU).
 */

export type DirectorMode = 'cloud' | 'local'

export type LocalGemmaStatus = 'idle' | 'downloading' | 'loading' | 'ready' | 'generating' | 'error'

export interface LocalGemmaChatTurn {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ModelTransfer {
  bytes: number
  size?: number
}

export interface LocalGemmaProgress {
  status: LocalGemmaStatus
  /** 0..100 download progress when downloading weights. */
  progress: number
  file?: string
  transfer?: ModelTransfer
}

export type LocalGemmaWorkerRequest =
  | {
      type: 'preload'
      requestId: string
      modelId: string
    }
  | {
      type: 'generate'
      requestId: string
      modelId: string
      messages: LocalGemmaChatTurn[]
      maxNewTokens?: number
    }
  | {
      type: 'abort'
      requestId: string
    }

export type LocalGemmaWorkerResponse =
  | {
      type: 'progress'
      requestId: string
      status: LocalGemmaStatus
      progress: number
      file?: string
      transfer?: ModelTransfer
    }
  | {
      type: 'token'
      requestId: string
      text: string
    }
  | {
      type: 'done'
      requestId: string
      text: string
    }
  | {
      type: 'error'
      requestId: string
      message: string
    }
