import type { TakeScene, TakeLine } from '../../shared/director-takes'
export type {
  TakeScene,
  TakeLine,
  TakeOrder,
  TakeProvider,
  Suggestion,
} from '../../shared/director-takes'
export function selectedTake(scene: TakeScene, lines: TakeLine[]) {
  const own = lines.filter((line) => line.shotId === scene.shotId)
  const review = own.find((line) => line.service === 'review')
  const ready = own.filter((line) => line.state === 'ready' && line.service !== 'review')
  return ready.find((line) => line.service === (review?.winner ?? scene.primary)) ?? ready[0]
}
