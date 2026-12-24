import { next, rewrite } from '@vercel/functions'
import { resolveContentSecurityPolicyForDeployment } from './content-security-policy.js'

const AD_FREE_COOKIE_RE = /(?:^|;\s*)crtv_ad_free=1(?:;|$)/
const STATIC_ASSET_EXT_RE = /\.[a-z0-9]+$/i
const STATIC_PREFIXES = ['/api/', '/assets/', '/vendor/', '/icons/']

function isHtmlNavigationPath(pathname: string): boolean {
  if (STATIC_ASSET_EXT_RE.test(pathname)) return false
  return !STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

export default async function middleware(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const policy = resolveContentSecurityPolicyForDeployment({
    vercelEnv: process.env.VERCEL_ENV,
    gitCommitRef: process.env.VERCEL_GIT_COMMIT_REF,
    pathname: url.pathname,
  })
  const headers = {
    'Content-Security-Policy': policy,
    Vary: 'Cookie',
  }

  const isAdFree = AD_FREE_COOKIE_RE.test(request.headers.get('cookie') ?? '')
  if (isAdFree && isHtmlNavigationPath(url.pathname)) {
    return rewrite(new URL('/index-adfree.html', request.url), { headers })
  }

  return next({ headers })
}

export const config = {
  matcher: ['/((?!api/|_vercel/insights).*)'],
}
