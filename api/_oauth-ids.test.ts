import { describe, expect, it } from 'vitest'
import { parseOAuthId } from './_oauth-ids.js'

describe('parseOAuthId', () => {
  it('accepts valid identifiers', () => {
    expect(parseOAuthId('tx-abc_123')).toBe('tx-abc_123')
  })

  it('rejects traversal and path-like values after decoding', () => {
    expect(parseOAuthId('.')).toBeNull()
    expect(parseOAuthId('..')).toBeNull()
    expect(parseOAuthId('%2e%2e')).toBeNull()
    expect(parseOAuthId('tx/part')).toBeNull()
    expect(parseOAuthId('')).toBeNull()
    expect(parseOAuthId(null)).toBeNull()
  })
})