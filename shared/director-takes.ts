export type TakeProvider = 'seedance' | 'muse'
export interface TakeScene {
  shotId: string
  prompt: string
  duration: number
  startSeconds?: number
  endSeconds?: number
  ratio: string
  primary: TakeProvider
  pair: boolean
  source?: {
    id: string
    operation: 'extend' | 'restyle'
    version: 'original' | 'edited'
    seconds: number
  }
}
export interface TakeLine {
  id: string
  shotId: string
  service: TakeProvider | 'review'
  wei: string
  state: 'waiting' | 'submitting' | 'running' | 'ready' | 'failed' | 'skipped' | 'uncertain'
  winner?: TakeProvider
  reason?: string
  credited?: boolean
}
export interface TakeOrder {
  id: string
  projectId: string
  scenes: TakeScene[]
  lines: TakeLine[]
  state: 'quoted' | 'reserved' | 'paid' | 'complete' | 'credited'
  created: number
  expires: number
  applied: string
  due: string
}
export interface Suggestion {
  shotId: string
  primary: TakeProvider
  pair: boolean
  reason: string
}
