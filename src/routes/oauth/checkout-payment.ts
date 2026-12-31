import type { GetCallsStatusReturnType } from 'viem/actions'
import type { SendOpsOptions, SendOpsResult, SmartWalletOp } from '@/hooks/use-smart-wallet-ops'
import {
  CheckoutPaymentTerminalError,
  confirmedTxHashFromCallsStatus,
  isCompleteBatchFailureStatusCode,
} from '@/routes/oauth/checkout-calls-status'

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

const TERMINAL_SEND_OPS = /^Transaction failed \(status (\d+)\)$/

/** EIP-5792 status 500 only — complete batch revert; not 400/600. */
export function isTerminalSendOpsFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const match = error.message.match(TERMINAL_SEND_OPS)
  if (!match) return false
  return isCompleteBatchFailureStatusCode(Number(match[1]))
}

export function shouldClearCheckoutPendingOnError(error: unknown): boolean {
  return error instanceof CheckoutPaymentTerminalError || isTerminalSendOpsFailure(error)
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

function checkoutStorageProbeKey(checkoutKey: string): string {
  return `${checkoutKey}:__preflight_probe`
}

type CheckoutStorage = Storage | (() => Storage)

function getStorage(source: CheckoutStorage): Storage {
  return typeof source === 'function' ? source() : source
}

/** Recheck the receipt after pricing, before allowing a new transfer. */
export function preflightCheckoutPaymentStorage(
  source: CheckoutStorage,
  key: string,
): PendingCheckoutPayment | null {
  const probeKey = checkoutStorageProbeKey(key)
  try {
    const storage = getStorage(source)
    const pending = readStoredCheckoutPayment(storage.getItem(key))
    if (pending) return pending
    const probe = `__pixels_checkout_preflight_${String(Date.now())}`
    storage.setItem(probeKey, probe)
    if (storage.getItem(probeKey) !== probe) {
      throw new Error(
        'Checkout could not save payment progress in this browser. Allow storage and try again.',
      )
    }
    storage.removeItem(probeKey)
    return null
  } catch (error) {
    if (error instanceof Error && error.message.includes('could not save payment progress')) {
      throw error
    }
    throw new Error(
      'Checkout could not save payment progress in this browser. Allow storage and try again.',
    )
  }
}

export type CheckoutPendingStore = ReturnType<typeof createCheckoutPendingStore>

export function createCheckoutPendingStore(source: CheckoutStorage, key: string) {
  function readReceipt(): PendingCheckoutPayment | null {
    try {
      return readStoredCheckoutPayment(getStorage(source).getItem(key))
    } catch {
      return null
    }
  }

  let session = readReceipt()

  return {
    read(): PendingCheckoutPayment | null {
      return session ?? readReceipt()
    },
    remember(payment: PendingCheckoutPayment): void {
      session = payment
      try {
        getStorage(source).setItem(key, JSON.stringify(payment))
      } catch {
        // Keep call id in this tab when persistence is blocked (private mode, quota).
      }
    },
    clear(): void {
      session = null
      try {
        getStorage(source).removeItem(key)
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
  const txHash = confirmedTxHashFromCallsStatus(status)
  if (!txHash) {
    throw new Error('The transfer is not verified yet. Retry verification without paying again.')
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
    callsStatusConfirmation: 'checkout',
    onSubmitted: ({ callId: submittedId }) => {
      input.onSubmitted({ ...input.paymentWallet, callId: submittedId })
    },
  })

  return { ...input.paymentWallet, callId, txHash }
}
