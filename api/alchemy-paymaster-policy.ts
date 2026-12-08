/// <reference types="node" />
/**
 * Server paymaster injection for sponsored wallet RPC methods (used by alchemy-rpc).
 */
import { getAddress, toHex } from 'viem'
import { predictPixelsSmartAccountForSigner } from './_pixels-smart-account.js'
import { USDC_ADDRESS_BY_CHAIN_ID } from './_usdc-by-chain-id.js'

const DEFAULT_MAX_GAS_USDC6 = 1_000_000

/** Wallet JSON-RPC methods that apply from→linked-SMA binding before paymaster injection. */
export const PAYMASTER_FROM_BOUND_METHODS = new Set([
  'wallet_prepareCalls',
  'wallet_requestQuote_v0',
])

export interface JsonRpcPreparePayload {
  method: string
  params?: unknown[]
}

/** Server-only gas policy id (`ALCHEMY_POLICY_ID`); no Vite fallback. */
export function readServerPaymasterPolicyId(): string | null {
  const policyId = process.env.ALCHEMY_POLICY_ID?.trim()
  return policyId || null
}

function readGasPolicyType(): string {
  return (
    process.env.ALCHEMY_GAS_POLICY_TYPE?.trim() ||
    process.env.VITE_ALCHEMY_GAS_POLICY_TYPE?.trim() ||
    'none'
  ).toLowerCase()
}

function readMaxGasUsdc6(): number {
  const rawMax = Number(
    process.env.ALCHEMY_GAS_MAX_USDC6?.trim() ||
      process.env.VITE_ALCHEMY_GAS_MAX_USDC6?.trim() ||
      DEFAULT_MAX_GAS_USDC6,
  )
  return Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : DEFAULT_MAX_GAS_USDC6
}

function parsePrepareCallsChainId(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw
  if (typeof raw === 'string' && /^0x[0-9a-f]+$/i.test(raw)) return Number.parseInt(raw, 16)
  return null
}

export function parsePrepareCallsFromAddress(param: Record<string, unknown>): `0x${string}` | null {
  const raw = param.from
  if (typeof raw !== 'string' || !raw.startsWith('0x')) return null
  try {
    return getAddress(raw)
  } catch {
    return null
  }
}

export function prepareCallsFromMatchesLinkedSignerSmartAccount(
  from: `0x${string}`,
  linkedSignerAddresses: readonly string[],
): boolean {
  if (linkedSignerAddresses.length === 0) return false
  const fromNormalized = getAddress(from)
  return linkedSignerAddresses.some((signer) => {
    const expected = predictPixelsSmartAccountForSigner(signer)
    return getAddress(expected) === fromNormalized
  })
}

export function buildPaymasterServiceCapability(chainId: number | null): Record<string, unknown> | null {
  const policyId = readServerPaymasterPolicyId()
  if (!policyId) return null

  const policyType = readGasPolicyType()
  const maxUsdc6 = readMaxGasUsdc6()

  if (policyType === 'erc20' && chainId !== null) {
    const tokenAddress = USDC_ADDRESS_BY_CHAIN_ID[chainId]
    if (tokenAddress) {
      return {
        policyId,
        erc20: {
          tokenAddress,
          maxTokenAmount: toHex(BigInt(maxUsdc6)),
          postOpSettings: { autoApprove: true },
        },
      }
    }
  }
  return { policyId }
}

export function stripSpoofedPaymasterCapabilities(capabilities: unknown): Record<string, unknown> {
  const existing =
    capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)
      ? { ...(capabilities as Record<string, unknown>) }
      : {}
  delete existing.paymasterService
  return existing
}

export function applyPaymasterToPrepareCallsParam(
  param: Record<string, unknown>,
  linkedSignerAddresses: readonly string[],
): Record<string, unknown> {
  const next = { ...param }
  const capabilities = stripSpoofedPaymasterCapabilities(next.capabilities)

  const from = parsePrepareCallsFromAddress(next)
  if (
    from &&
    prepareCallsFromMatchesLinkedSignerSmartAccount(from, linkedSignerAddresses)
  ) {
    const paymasterService = buildPaymasterServiceCapability(parsePrepareCallsChainId(next.chainId))
    if (paymasterService) {
      capabilities.paymasterService = paymasterService
    }
  }

  if (Object.keys(capabilities).length > 0) {
    next.capabilities = capabilities
  } else {
    delete next.capabilities
  }
  return next
}

/** Strip client paymaster capabilities; inject the server policy when `from` matches a linked SMA. */
export function applyServerPaymasterPolicy(
  payload: JsonRpcPreparePayload,
  linkedSignerAddresses?: readonly string[],
): JsonRpcPreparePayload {
  if (!PAYMASTER_FROM_BOUND_METHODS.has(payload.method) || !Array.isArray(payload.params)) {
    return payload
  }
  const first = payload.params[0]
  if (!first || typeof first !== 'object') return payload

  const param = applyPaymasterToPrepareCallsParam(
    first as Record<string, unknown>,
    linkedSignerAddresses ?? [],
  )
  return { ...payload, params: [param, ...payload.params.slice(1)] }
}