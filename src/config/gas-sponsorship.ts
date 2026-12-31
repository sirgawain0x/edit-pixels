import { USDC_ADDRESS_BY_CHAIN_ID } from '@/config/chains'
import { ALCHEMY_GAS_POLICY_TYPE } from '@/config/alchemy'

/**
 * Gas payment mode helpers for Alchemy smart wallet operations.
 *
 * The actual `ALCHEMY_POLICY_ID` and `paymasterService` capabilities are injected
 * server-side by `/api/alchemy-rpc?target=wallet` on `wallet_prepareCalls` and
 * `wallet_requestQuote_v0` so
 * neither the API key nor policy ID is exposed in the browser bundle.
 */

/** Cap on USDC spent on gas per user operation (6 decimals). Default $1. */
export const DEFAULT_MAX_GAS_USDC6 = 1_000_000

/**
 * USDC (6 decimals) a balance check holds back for ERC-20 gas.
 * The paymaster cap is a charge ceiling; recent Base user operations cost a few cents.
 */
const PURCHASE_GAS_RESERVE_USDC6 = 50_000

/** Extra USDC (6 decimals) to reserve so an ERC-20 paymaster can collect gas. */
export function getPurchaseGasBufferUsdc6(chainId: number): number {
  if (ALCHEMY_GAS_POLICY_TYPE !== 'erc20') return 0
  if (!(chainId in USDC_ADDRESS_BY_CHAIN_ID)) return 0
  return PURCHASE_GAS_RESERVE_USDC6
}

/**
 * Capabilities are injected server-side by `/api/alchemy-rpc?target=wallet`
 * so `ALCHEMY_POLICY_ID` stays private.
 */
export function buildGasPaymasterCapabilities(_chainId: number): null {
  return null
}
