import type { Account, Batch } from './store.js'

// Keep aggregate service history per account. Do not send wallet IDs or previous prompts to Gemini.
export function recordPerformance(batch: Batch, account: Account, now: number) {
  if (batch.state !== 'complete' || !batch.settledAt) return
  const history = (account.performance ??= {})
  for (const line of batch.lines) {
    if (line.service === 'review') continue
    const entry = (history[line.service] ??= {
      delivered: 0,
      failed: 0,
      reviewWins: 0,
      reviewCount: 0,
      totalWaitMs: 0,
    })
    if (line.state === 'failed') {
      entry.failed++
      continue
    }
    if (line.state !== 'ready') continue
    entry.delivered++
    entry.totalWaitMs += (batch.tasks[line.id]?.completedAt ?? now) - batch.settledAt
    const review = batch.lines.find(
      (r) => r.shotId === line.shotId && r.service === 'review' && r.state === 'ready',
    )
    if (review?.winner) {
      entry.reviewCount++
      if (review.winner === line.service) entry.reviewWins++
    }
  }
}
