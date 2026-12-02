import { describe, expect, it } from 'vitest'
import {
  grantableScopesFromTransaction,
  OAUTH_PIXELS_SCOPE_ALLOWLIST,
  readOAuthScopeStrings,
} from './_oauth-scopes.js'

describe('readOAuthScopeStrings', () => {
  it('keeps only string array elements', () => {
    expect(readOAuthScopeStrings(['pixels:read', 1, null, 'evil'])).toEqual([
      'pixels:read',
      'evil',
    ])
  })
})

describe('OAUTH_PIXELS_SCOPE_ALLOWLIST', () => {
  it('lists every grantable pixels scope', () => {
    expect(OAUTH_PIXELS_SCOPE_ALLOWLIST).toEqual([
      'pixels:read',
      'pixels:generate',
      'pixels:direct',
    ])
  })
})

describe('grantableScopesFromTransaction', () => {
  it('drops unknown scopes', () => {
    expect(grantableScopesFromTransaction(['pixels:read', 'admin:all'])).toEqual(['pixels:read'])
  })

  it('drops known scopes that were not requested on the transaction', () => {
    expect(grantableScopesFromTransaction(['pixels:read'])).toEqual(['pixels:read'])
    expect(grantableScopesFromTransaction(['pixels:read'])).not.toContain('pixels:direct')
  })

  it('keeps every allowlisted scope present on the transaction', () => {
    expect(grantableScopesFromTransaction(['pixels:read', 'pixels:generate', 'pixels:direct'])).toEqual(
      ['pixels:read', 'pixels:generate', 'pixels:direct'],
    )
  })
})