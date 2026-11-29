import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { Route } from '@/routes/projects/new'

const mocks = vi.hoisted(() => ({
  auth: { configured: true, ready: true, authenticated: false, connect: vi.fn() },
  createProject: vi.fn().mockResolvedValue({ success: true, project: { id: 'new-project' } }),
  navigate: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: ({ children }: { children: ReactNode }) => children,
  useNavigate: () => mocks.navigate,
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))
vi.mock('@/context/wallet-context', () => ({ useWalletContext: () => mocks.auth }))
vi.mock('@/components/wallet-connect-button', () => ({ WalletConnectButton: () => null }))
vi.mock('@/features/projects/hooks/use-project-actions', () => ({
  useCreateProject: () => mocks.createProject,
}))
vi.mock('@/features/projects/stores/project-store', () => ({ useProjectStore: {} }))
vi.mock('@/features/projects/deps/storage-contract', () => ({
  isLocalWorkspaceFolderAvailable: () => true,
}))

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
})

it('restores project details after sign-in and creates the project without a connected wallet', async () => {
  const NewProject = Route.options.component!
  const firstVisit = render(<NewProject />)
  fireEvent.change(screen.getByLabelText(/projects.form.projectName/), {
    target: { value: 'First cut' },
  })
  fireEvent.change(screen.getByLabelText('projects.form.description'), {
    target: { value: 'A vertical edit' },
  })
  fireEvent.click(screen.getByRole('button', { name: /Shorts \/ TikTok \/ Reels/ }))
  const submit = () =>
    screen.getByRole<HTMLButtonElement>('button', {
      name: 'projects.form.createProject',
    })
  await waitFor(() => expect(submit().disabled).toBe(false))
  fireEvent.click(submit())
  await waitFor(() => expect(mocks.auth.connect).toHaveBeenCalledOnce())
  expect(mocks.createProject).not.toHaveBeenCalled()

  firstVisit.unmount()
  mocks.auth.authenticated = true
  render(<NewProject />)
  expect(screen.getByLabelText<HTMLInputElement>(/projects.form.projectName/).value).toBe(
    'First cut',
  )
  expect(screen.getByLabelText<HTMLTextAreaElement>('projects.form.description').value).toBe(
    'A vertical edit',
  )
  expect(
    screen.getByRole('button', { name: /Shorts \/ TikTok \/ Reels/, pressed: true }),
  ).toBeTruthy()

  await waitFor(() => expect(submit().disabled).toBe(false))
  fireEvent.click(submit())
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/editor/$projectId',
      params: { projectId: 'new-project' },
    }),
  )
  expect(mocks.createProject).toHaveBeenCalledWith({
    name: 'First cut',
    description: 'A vertical edit',
    width: 1080,
    height: 1920,
    fps: 30,
  })
  expect(window.sessionStorage.length).toBe(0)
})
