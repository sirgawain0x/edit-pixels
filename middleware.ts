import { next } from '@vercel/functions'
import { resolveContentSecurityPolicyForDeployment } from './content-security-policy.js'

export default async function middleware(request: Request): Promise<Response> {
  const policy = resolveContentSecurityPolicyForDeployment({
    vercelEnv: process.env.VERCEL_ENV,
    gitCommitRef: process.env.VERCEL_GIT_COMMIT_REF,
    pathname: new URL(request.url).pathname,
  })
  return next({
    headers: {
      'Content-Security-Policy': policy,
    },
  })
}

export const config = {
  matcher: ['/((?!api/|_vercel/insights).*)'],
}
