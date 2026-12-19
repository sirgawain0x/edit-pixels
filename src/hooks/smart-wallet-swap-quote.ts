import type { Address } from 'viem'
import {
  swapActions,
  type RequestQuoteV0Params,
  type SwapActions,
} from '@alchemy/wallet-apis/experimental'
/**
 * Swap quotes must send the provisioned smart account as `from` (RPC `params[0].from`)
 * so the server can bind gas sponsorship. The SDK defaults to the signer EOA when
 * `account` is omitted — see @alchemy/wallet-apis requestQuoteV0.
 */
export function bindSwapActionsToSmartAccount(
  client: Parameters<typeof swapActions>[0],
  smartAccountAddress: Address | undefined,
): SwapActions {
  const base = swapActions(client)
  return {
    requestQuoteV0: async (params: RequestQuoteV0Params) => {
      const account = params.account ?? smartAccountAddress
      if (!account) {
        return Promise.reject(new Error('Smart account not provisioned yet'))
      }
      return base.requestQuoteV0({ ...params, account })
    },
  }
}