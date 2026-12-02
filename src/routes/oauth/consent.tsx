import { createFileRoute } from '@tanstack/react-router'
import { OAuthConsentPage } from '@/components/oauth-consent-page'

export const Route = createFileRoute('/oauth/consent')({
  validateSearch: (search: Record<string, unknown>) => ({
    tx: typeof search.tx === 'string' ? search.tx : '',
  }),
  component: OAuthConsentRoute,
})

function OAuthConsentRoute() {
  const { tx } = Route.useSearch()
  return <OAuthConsentPage txId={tx} />
}
