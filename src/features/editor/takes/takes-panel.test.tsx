import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { it, expect, vi, afterEach } from 'vitest'
import { TakesPanel } from './takes-panel'
const api = vi.fn()
const send = vi.fn()
vi.mock('../deps/generative', () => ({ useGenerativeAuth: () => ({ signerAddress: 'creator' }) }))
vi.mock('../deps/media-library', () => ({ useMediaLibraryStore: () => 'project' }))
vi.mock('@/hooks/use-smart-wallet-ops', () => ({
  useSmartWalletOps: () => ({ ready: true, sendOps: send }),
}))
vi.mock('../director/build-director-payment', () => ({
  getDirectorTreasuryAddress: () => 'treasury',
  buildDirectorPaymentOp: (wei: bigint) => ({ wei }),
}))
vi.mock('../seedance/seedance-client', () => ({
  postSeedanceApi: (_path: string, _auth: unknown, body: unknown) => api(body),
}))
vi.mock('./prepare', () => ({ prepare: vi.fn() }))
vi.mock('./placement', () => ({ assemble: vi.fn(), swap: vi.fn(), placeClipResult: vi.fn() }))
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.clearAllMocks()
})
const shots = [
  { shotId: 'intro', prompt: 'A street' },
  { shotId: 'hook', prompt: 'Skyline' },
]
const order = {
  id: 'id',
  projectId: 'project',
  state: 'quoted',
  lines: [{ id: 'a', service: 'muse', wei: '100', shotId: 'intro' }],
  applied: '50',
  due: '50',
}
it('allows overriding Gemini, itemizes before approval and confirms a transfer only once', async () => {
  api
    .mockResolvedValueOnce(
      shots.map((s) => ({ ...s, primary: 'muse', pair: true, reason: 'Compare movement' })),
    )
    .mockResolvedValueOnce(order)
    .mockResolvedValueOnce({ ...order, state: 'reserved' })
    .mockRejectedValueOnce(new Error('Confirmation interrupted'))
    .mockResolvedValueOnce({ ...order, state: 'paid' })
    .mockResolvedValue({ order: { ...order, state: 'paid' }, links: {} })
  send.mockResolvedValue({ txHash: 'tx' })
  render(<TakesPanel shots={shots} />)
  fireEvent.click(screen.getByText('Director · Compare takes'))
  fireEvent.click(screen.getByText('Ask Gemini to recommend takes'))
  await screen.findAllByText('Compare movement')
  fireEvent.click(screen.getAllByRole('checkbox')[0]!)
  fireEvent.click(screen.getByText('Get itemized quote'))
  const approve = await screen.findByText('Approve and render')
  expect(api.mock.calls[1]![0].scenes.map((x: { pair: boolean }) => x.pair)).toEqual([false, true])
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(approve)
  fireEvent.click(await screen.findByText('Retry confirmation without paying again'))
  await waitFor(() =>
    expect(api.mock.calls.filter((c) => c[0].action === 'confirm')).toHaveLength(2),
  )
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith([{ wei: 50n }], expect.anything())
})
