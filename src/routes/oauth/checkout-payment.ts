import type { GetCallsStatusReturnType } from 'viem/actions'
import { primaryTxHashFromCallsStatus } from '@/hooks/calls-status-tx-hash'
import type { SendOpsOptions, SendOpsResult, SmartWalletOp } from '@/hooks/use-smart-wallet-ops'

export interface PendingCheckoutPayment {
  signer: string
  payer: string
  txHash?: string
  callId?: string
}

export type ConfirmedCheckoutPayment = PendingCheckoutPayment & { txHash: string }

export type CheckoutSendOps = (
  ops: SmartWalletOp[],
  options?: SendOpsOptions,
) => Promise<SendOpsResult>

export type CheckoutGetCallsStatus = (callId: string) => Promise<GetCallsStatusReturnType>

export class CheckoutPaymentTerminalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CheckoutPaymentTerminalError'
  }
}

/** Definitive on-chain failure — user may pay again; not a retryable wait/RPC blip. */
export function isTerminalCallsStatus(status: GetCallsStatusReturnType): boolean {
  if (status.status === 'failure') return true
  if (status.status === 'success' || status.status === 'pending' || status.status === undefined) {
    return false
  }
  const code = status.statusCode
  return code >= 400 && code < 600
}

export function isCheckoutPaymentTerminalError(error: unknown): error is CheckoutPaymentTerminalError {
  return error instanceof CheckoutPaymentTerminalError
}

const TERMINAL_SEND_OPS = /^Transaction failed \(status (\d+)\)$/

/** Terminal failure from sendOps wait (mined/reverted batch), not a transport timeout. */
export function isTerminalSendOpsFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const match = error.message.match(TERMINAL_SEND_OPS)
  if (!match) return false
  const code = Number(match[1])
  return code >= 400 && code < 600
}

export function shouldClearCheckoutPendingOnError(error: unknown): boolean {
  return isCheckoutPaymentTerminalError(error) || isTerminalSendOpsFailure(error)
}

export function readStoredCheckoutPayment(raw: string | null): PendingCheckoutPayment | null {
  if (raw === null || raw === 'null') return null
  try {
    const parsed = JSON.parse(raw) as PendingCheckoutPayment | null
    if (!parsed?.signer || !parsed?.payer) return null
    if (!parsed.txHash && !parsed.callId) return null
    return parsed
  } catch {
    return null
  }
}

export function hasCheckoutPaymentPending(
  payment: PendingCheckoutPayment | null,
): payment is PendingCheckoutPayment {
  return payment !== null
}

/** Proves localStorage is writable before submitting a sponsored transfer. */
export function preflightCheckoutPaymentStorage(storage: Storage, key: string): void {
  try {
    const probe = `__pixels_checkout_preflight_${String(Date.now())}`
    storage.setItem(key, probe)
    if (storage.getItem(key) !== probe) {
      throw new Error(
        'Checkout could not save payment progress in this browser. Allow storage and try again.',
      )
    }
    storage.removeItem(key)
  } catch (error) {
    if (error instanceof Error && error.message.includes('could not save payment progress')) {
      throw error
    }
    throw new Error(
      'Checkout could not save payment progress in this browser. Allow storage and try again.',
    )
  }
}

export function createCheckoutPendingStore(storage: Storage, key: string) {
  let session: PendingCheckoutPayment | null = readStoredCheckoutPayment(storage.getItem(key))

  return {
    read(): PendingCheckoutPayment | null {
      return session ?? readStoredCheckoutPayment(storage.getItem(key))
    },
    remember(payment: PendingCheckoutPayment): void {
      session = payment
      try {
        storage.setItem(key, JSON.stringify(payment))
      } catch {
        // Keep call id in this tab when persistence is blocked (private mode, quota).
      }
    },
    clear(): void {
      session = null
      try {
        storage.removeItem(key)
      } catch {
        // A retained receipt is safe to verify again when storage works.
      }
    },
    sessionPayment(): PendingCheckoutPayment | null {
      return session
    },
  }
}

export async function resolveCheckoutPaymentTxHash(
  payment: PendingCheckoutPayment,
  getCallsStatus: CheckoutGetCallsStatus,
): Promise<ConfirmedCheckoutPayment> {
  if (payment.txHash) return payment as ConfirmedCheckoutPayment
  if (!payment.callId) {
    throw new Error('This payment record is incomplete. Contact support if funds left your wallet.')
  }

  const status = await getCallsStatus(payment.callId)
  if (status.status === 'pending' || status.status === undefined) {
    throw new Error(
      'The transfer is not verified yet. Retry verification without paying again.',
    )
  }
  if (isTerminalCallsStatus(status)) {
    throw new CheckoutPaymentTerminalError(
      `Transaction failed (status ${String(status.statusCode)})`,
    )
  }
  if (status.status !== 'success') {
    throw new Error(
      'The transfer is not verified yet. Retry verification without paying again.',
    )
  }

  const txHash = primaryTxHashFromCallsStatus(status)
  if (!txHash) {
    throw new Error(
      'The transfer is not verified yet. Retry verification without paying again.',
    )
  }

  return { ...payment, txHash }
}

/**
 * Submits the USDC transfer and confirms it mined. `onSubmitted` runs with the call id before the
 * confirmation wait so a timeout after submit is recoverable via verify.
 */
export async function payCheckoutUsdcTransfer(input: {
  paymentWallet: Pick<PendingCheckoutPayment, 'signer' | 'payer'>
  buildOp: () => SmartWalletOp
  sendOps: CheckoutSendOps
  onSubmitted: (payment: PendingCheckoutPayment) => void
}): Promise<ConfirmedCheckoutPayment> {
  const { callId, txHash } = await input.sendOps([input.buildOp()], {
    onSubmitted: ({ callId: submittedId }) => {
      input.onSubmitted({ ...input.paymentWallet, callId: submittedId })
    },
  })

  return { ...input.paymentWallet, callId, txHash }
}