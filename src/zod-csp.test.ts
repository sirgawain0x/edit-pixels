import { describe, expect, it } from 'vitest'
import { globalConfig } from 'zod/v4/core'
import './zod-csp'

describe('zod-csp', () => {
  it('sets global jitless (same effect as config({ jitless: true }) from zod/v4/core)', () => {
    expect(globalConfig.jitless).toBe(true)
  })
})
