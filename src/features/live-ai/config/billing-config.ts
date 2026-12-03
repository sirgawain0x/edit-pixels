import { isSuperfluidConfigured } from '@/config/metoken'

export type LiveAiBillingConfigIssueCode =
  | 'missing_superfluid_receiver'
  | 'missing_alchemy_api_key'
  | 'missing_alchemy_policy'

export interface LiveAiBillingConfigIssue {
  code: LiveAiBillingConfigIssueCode
  /** Operator-facing hint for logs / dev UI. */
  message: string
}

/**
 * Validates client-side env required for Live AI billing.
 * Does not check secret values — only presence of required VITE_* vars.
 */
export function getLiveAiBillingConfigIssues(): LiveAiBillingConfigIssue[] {
  const issues: LiveAiBillingConfigIssue[] = []

  if (!isSuperfluidConfigured()) {
    issues.push({
      code: 'missing_superfluid_receiver',
      message:
        'Set VITE_SUPERFLUID_RECEIVER (Base treasury) and VITE_CRTVAIX_ADDRESS (Wrapped Super Token on Base).',
    })
  }

  return issues
}

export function isLiveAiBillingEnvReady(): boolean {
  return getLiveAiBillingConfigIssues().length === 0
}
