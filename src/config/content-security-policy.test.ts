import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  HCAPTCHA_ORIGINS,
  HCAPTCHA_SCRIPT_EVAL_SOURCE,
  STAGING_PREVIEW_EXTRA_PRIVY_ORIGINS,
  LEGACY_STAGING_CONTENT_SECURITY_POLICY_REPORT_ONLY,
  MEDIA_URL_IMPORT_WORKER_PATH,
  PRODUCTION_CONTENT_SECURITY_POLICY,
  buildPreviewStagingContentSecurityPolicy,
  parseContentSecurityPolicyDirectives,
  resolveContentSecurityPolicyHeaders,
  resolveContentSecurityPolicyForDeployment,
  shouldUsePreviewStagingContentSecurityPolicy,
} from '../../content-security-policy.js'

interface HeaderEntry {
  key: string
  value: string
}

interface HeaderRoute {
  source: string
  headers: HeaderEntry[]
}

function siteHeaders(): HeaderEntry[] {
  const vercel = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as {
    headers: HeaderRoute[]
  }
  const site = vercel.headers.find((entry) => entry.source === '/(.*)')
  if (!site) throw new Error('site header route missing')
  return site.headers
}

function directiveSources(policy: string, directive: string): string[] {
  return parseContentSecurityPolicyDirectives(policy).get(directive) ?? []
}

function assertDirectiveSuperset(next: string, legacy: string): void {
  const nextDirectives = parseContentSecurityPolicyDirectives(next)
  for (const [directive, legacySources] of parseContentSecurityPolicyDirectives(legacy)) {
    const nextSources = new Set(nextDirectives.get(directive) ?? [])
    for (const source of legacySources) {
      expect(nextSources.has(source), `${directive} missing ${source}`).toBe(true)
    }
  }
}

describe('content security policy', () => {
  it('does not allow esm.sh or cdn.jsdelivr.net in script-src', () => {
    for (const policy of [
      PRODUCTION_CONTENT_SECURITY_POLICY,
      buildPreviewStagingContentSecurityPolicy(),
    ]) {
      const sources = directiveSources(policy, 'script-src')
      expect(sources.some((source) => source.includes('esm.sh'))).toBe(false)
      expect(sources.some((source) => source.includes('jsdelivr'))).toBe(false)
    }
  })

  it('allows Hugging Face Xet CDN (https://*.hf.co) for model downloads in production and preview/staging', () => {
    const hfCo = 'https://*.hf.co'
    for (const policy of [
      PRODUCTION_CONTENT_SECURITY_POLICY,
      buildPreviewStagingContentSecurityPolicy(),
    ]) {
      expect(directiveSources(policy, 'connect-src')).toContain(hfCo)
    }
  })

  it('allows the LottieFiles asset CDN for previews and archive downloads', () => {
    const assetOrigin = 'https://assets-v2.lottiefiles.com'
    for (const policy of [
      PRODUCTION_CONTENT_SECURITY_POLICY,
      buildPreviewStagingContentSecurityPolicy(),
    ]) {
      expect(directiveSources(policy, 'img-src')).toContain(assetOrigin)
      expect(directiveSources(policy, 'connect-src')).toContain(assetOrigin)
    }
  })

  it('allows arbitrary HTTP(S) connections only for the direct media import worker', () => {
    const workerPolicy = resolveContentSecurityPolicyForDeployment({
      pathname: MEDIA_URL_IMPORT_WORKER_PATH,
    })
    const editorPolicy = resolveContentSecurityPolicyForDeployment({ pathname: '/editor' })
    expect(directiveSources(workerPolicy, 'connect-src')).toEqual(['http:', 'https:'])
    expect(directiveSources(workerPolicy, 'default-src')).toEqual(["'none'"])
    expect(directiveSources(editorPolicy, 'connect-src')).not.toContain('https:')
    expect(directiveSources(editorPolicy, 'connect-src')).not.toContain('http:')
  })

  it('keeps CSP out of committed vercel.json and preserves X-Frame-Options: DENY', () => {
    const headers = siteHeaders()
    expect(headers.some((header) => header.key === 'Content-Security-Policy-Report-Only')).toBe(
      false,
    )
    expect(headers.some((header) => header.key === 'Content-Security-Policy')).toBe(false)
    expect(headers.map((header) => header.key).sort()).toEqual([
      'X-Content-Type-Options',
      'X-Frame-Options',
      'X-XSS-Protection',
    ])
    expect(Object.fromEntries(headers.map(({ key, value }) => [key, value]))).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-XSS-Protection': '1; mode=block',
    })
  })

  it('resolves enforcing CSP from VERCEL_ENV and git ref (middleware contract)', () => {
    const prodPolicy = resolveContentSecurityPolicyForDeployment({
      vercelEnv: 'production',
      gitCommitRef: 'prod',
    })
    expect(prodPolicy).toBe(PRODUCTION_CONTENT_SECURITY_POLICY)
    expect(prodPolicy).not.toContain('https://*.privy.io')

    const previewPolicy = resolveContentSecurityPolicyForDeployment({
      vercelEnv: 'preview',
      gitCommitRef: 'agent/privy-hcaptcha-csp-preview-33fa',
    })
    expect(previewPolicy).toBe(buildPreviewStagingContentSecurityPolicy())
    expect(directiveSources(previewPolicy, 'connect-src')).toContain('https://*.privy.io')

    const stagingBranchPolicy = resolveContentSecurityPolicyForDeployment({
      vercelEnv: 'production',
      gitCommitRef: 'staging',
    })
    expect(stagingBranchPolicy).toBe(buildPreviewStagingContentSecurityPolicy())
  })

  it('emits enforcing Content-Security-Policy (never report-only) for prod, staging, and preview', () => {
    expect(
      shouldUsePreviewStagingContentSecurityPolicy({
        vercelEnv: 'production',
        gitCommitRef: 'prod',
      }),
    ).toBe(false)

    const production = resolveContentSecurityPolicyHeaders({
      vercelEnv: 'production',
      gitCommitRef: 'prod',
    })
    expect(production).toHaveLength(1)
    expect(production.some((header) => header.key === 'Content-Security-Policy-Report-Only')).toBe(
      false,
    )
    expect(production[0]?.key).toBe('Content-Security-Policy')
    expect(production[0]?.value).toBe(PRODUCTION_CONTENT_SECURITY_POLICY)

    for (const input of [
      { vercelEnv: 'preview', gitCommitRef: 'agent/privy-hcaptcha-csp-preview-33fa' },
      { vercelEnv: 'production', gitCommitRef: 'staging' },
    ]) {
      expect(shouldUsePreviewStagingContentSecurityPolicy(input)).toBe(true)
      const headers = resolveContentSecurityPolicyHeaders(input)
      expect(headers.some((header) => header.key === 'Content-Security-Policy-Report-Only')).toBe(
        false,
      )
      const enforcing =
        headers.find((header) => header.key === 'Content-Security-Policy')?.value ?? ''
      for (const name of ['script-src', 'frame-src', 'connect-src', 'style-src'] as const) {
        for (const origin of HCAPTCHA_ORIGINS) {
          expect(directiveSources(enforcing, name), name).toContain(origin)
        }
      }
      expect(directiveSources(enforcing, 'script-src')).toContain(HCAPTCHA_SCRIPT_EVAL_SOURCE)
      expect(directiveSources(enforcing, 'connect-src')).toContain('https://storage.googleapis.com')
    }
  })

  it('keeps preview/staging enforcing CSP as a superset of legacy staging report-only', () => {
    const enforcing = buildPreviewStagingContentSecurityPolicy()
    assertDirectiveSuperset(enforcing, LEGACY_STAGING_CONTENT_SECURITY_POLICY_REPORT_ONLY)

    for (const origin of ['https://auth.privy.io', ...STAGING_PREVIEW_EXTRA_PRIVY_ORIGINS]) {
      expect(directiveSources(enforcing, 'connect-src')).toContain(origin)
      expect(directiveSources(enforcing, 'frame-src')).toContain(origin)
    }
    for (const origin of [
      'wss://relay.walletconnect.com',
      'wss://relay.walletconnect.org',
      'wss://www.walletlink.org',
      'https://*.rpc.privy.systems',
    ]) {
      expect(directiveSources(enforcing, 'connect-src')).toContain(origin)
    }
  })

  it('allows Privy, font, worker, GCS upload, and Coinbase origins in production enforcing CSP', () => {
    const value = PRODUCTION_CONTENT_SECURITY_POLICY

    for (const required of [
      "default-src 'self'",
      'https://auth.privy.io',
      'https://privy.create.creativeplatform.xyz',
      'https://explorer-api.walletconnect.com',
      'https://verify.walletconnect.com',
      'https://verify.walletconnect.org',
      'https://challenges.cloudflare.com',
      'wss://relay.walletconnect.com',
      'wss://relay.walletconnect.org',
      'wss://www.walletlink.org',
      'https://*.rpc.privy.systems',
      'https://accounts.google.com',
      'https://farcaster.xyz',
      'https://warpcast.com',
      'https://fonts.googleapis.com',
      'https://fonts.gstatic.com',
      'https://pay.coinbase.com',
      'https://hcaptcha.com',
      'https://*.hcaptcha.com',
      'https://storage.googleapis.com',
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
    ]) {
      expect(value, required).toContain(required)
    }
    expect(directiveSources(value, 'connect-src')).toContain('https://storage.googleapis.com')
  })

  it('allows Google AdSense origins in production and preview/staging enforcing CSP', () => {
    const requiredByDirective = {
      'script-src': [
        'https://pagead2.googlesyndication.com',
        'https://*.googlesyndication.com',
        'https://*.doubleclick.net',
        'https://*.adtrafficquality.google',
        'https://www.googleadservices.com',
        'https://www.google.com',
        'https://fundingchoicesmessages.google.com',
      ],
      'img-src': [
        'https://pagead2.googlesyndication.com',
        'https://*.googlesyndication.com',
        'https://*.doubleclick.net',
        'https://*.adtrafficquality.google',
        'https://www.google.com',
        'https://www.gstatic.com',
        'https://*.gstatic.com',
      ],
      'child-src': [
        'https://googleads.g.doubleclick.net',
        'https://*.doubleclick.net',
        'https://*.googlesyndication.com',
        'https://*.adtrafficquality.google',
        'https://www.google.com',
        'https://fundingchoicesmessages.google.com',
      ],
      'frame-src': [
        'https://googleads.g.doubleclick.net',
        'https://*.doubleclick.net',
        'https://*.googlesyndication.com',
        'https://*.adtrafficquality.google',
        'https://www.google.com',
        'https://fundingchoicesmessages.google.com',
      ],
      'connect-src': [
        'https://pagead2.googlesyndication.com',
        'https://*.googlesyndication.com',
        'https://*.doubleclick.net',
        'https://*.adtrafficquality.google',
        'https://www.google.com',
        'https://fundingchoicesmessages.google.com',
      ],
    }

    for (const policy of [
      PRODUCTION_CONTENT_SECURITY_POLICY,
      buildPreviewStagingContentSecurityPolicy(),
    ]) {
      for (const [directive, origins] of Object.entries(requiredByDirective)) {
        const sources = directiveSources(policy, directive)
        for (const origin of origins) {
          expect(sources, `${directive} missing ${origin}`).toContain(origin)
        }
      }
    }
  })
})
