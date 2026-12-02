import { createFileRoute } from '@tanstack/react-router'
import { OAuthConsentPage } from '@/components/oauth-consent-page'
import { useWalletContext } from '@/context/wallet-context'

export const Route = createFileRoute('/oauth/consent')({
  validateSearch: (search: Record<string, unknown>) => ({
    tx: typeof search.tx === 'string' ? search.tx : '',
  }),
  component: OAuthConsentRoute,
})

function OAuthConsentRoute() {
  const { tx } = Route.useSearch()
  const { user } = useWalletContext()
  const remountKey = `${tx}:${user?.id ?? 'signed-out'}`
  return <OAuthConsentPage key={remountKey} txId={tx} />
}
