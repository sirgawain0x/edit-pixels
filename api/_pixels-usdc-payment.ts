/// <reference types="node" />
/**
 * On-chain Base mainnet USDC transfer verification for MCP OAuth checkout.
 * Reuses the shared EOA + ERC-4337 smart-account Transfer verifier and Base RPC fallback.
 */

import { createPublicClient, getAddress, type Address, type Hex } from 'viem'
import { base } from 'viem/chains'
import { baseBillingTransport } from './_base-billing-transport.js'
import { verifyCrtvaiPaymentFromReceipt } from './_pixels-crtvai-payment.js'
import { USDC_ADDRESS_BY_CHAIN_ID } from './_usdc-by-chain-id.js'

const BASE_USDC_ADDRESS = USDC_ADDRESS_BY_CHAIN_ID[base.id]

type UsdcReceiptVerifyResult =
  | { ok: true; amountUsdc6: bigint; logIndex: number; blockTimestampMs: number }
  | { ok: false; reason: string }

export async function verifyBaseUsdcPayment(options: {
  txHash: Hex
  payer: Address
  verifiedSignerAddress: Address
  treasuryAddress: Address
  minAmountUsdc6: bigint
}): Promise<UsdcReceiptVerifyResult> {
  if (!BASE_USDC_ADDRESS) {
    return { ok: false, reason: 'Base USDC contract address is not configured' }
  }
  try {
    const client = createPublicClient({
      chain: base,
      transport: baseBillingTransport({ timeout: 10_000 }),
    })
    const [receipt, tx] = await Promise.all([
      client.getTransactionReceipt({ hash: options.txHash }),
      client.getTransaction({ hash: options.txHash }),
    ])
    const verified = verifyCrtvaiPaymentFromReceipt({
      receipt,
      txFrom: getAddress(tx.from),
      txTo: tx.to ? getAddress(tx.to) : null,
      verifiedSignerAddress: getAddress(options.verifiedSignerAddress),
      payerAddress: getAddress(options.payer),
      treasuryAddress: getAddress(options.treasuryAddress),
      minAmountWei: options.minAmountUsdc6,
      tokenAddress: BASE_USDC_ADDRESS,
      tokenSymbol: 'USDC',
    })
    if (!verified.ok) return verified

    const block = await client.getBlock({ blockNumber: receipt.blockNumber })
    return {
      ok: true,
      amountUsdc6: verified.amountWei,
      logIndex: verified.logIndex,
      blockTimestampMs: Number(block.timestamp) * 1000,
    }
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'Payment verification failed',
    }
  }
}
