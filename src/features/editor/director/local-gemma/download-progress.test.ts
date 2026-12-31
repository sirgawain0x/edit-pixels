import { expect, it, vi } from 'vitest'
import { createDownloadReporter } from './download-progress'

it('ignores interleaved file percentages and waits for model initialization', () => {
  const report = vi.fn()
  const update = createDownloadReporter(report)
  update({ status: 'progress_total', loaded: 23, total: 100 })
  update({ status: 'progress', file: 'audio', loaded: 1, total: 2 })
  update({ status: 'ready' })
  expect(report).toHaveBeenCalledTimes(1)
  expect(report).toHaveBeenCalledWith({
    status: 'downloading',
    progress: 23,
    transfer: { bytes: 23, size: 100 },
  })
  update({ status: 'progress_total', loaded: 100, total: 100 })
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({ status: 'loading', progress: 100 }),
  )
})

it('shows only bytes when model metadata is missing', () => {
  const report = vi.fn()
  createDownloadReporter(report)({
    status: 'progress',
    file: 'decoder',
    loaded: 4,
    total: 8,
  })
  expect(report).toHaveBeenCalledWith({
    status: 'downloading',
    progress: 0,
    transfer: { bytes: 4, size: undefined },
  })
})
