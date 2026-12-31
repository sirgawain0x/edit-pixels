import type { CheckoutUiState } from '@/routes/oauth/checkout-payment-panel'
import { bindMcpCheckoutActions, mcpCheckoutPendingForUi } from '@/routes/oauth/use-mcp-checkout-actions'
import { useMcpCheckoutState } from '@/routes/oauth/use-mcp-checkout-state'
import type { McpCheckoutDeps, McpCheckoutQuoteResult } from '@/routes/oauth/use-mcp-checkout-types'

export type { McpCheckoutDeps } from '@/routes/oauth/use-mcp-checkout-types'

export function useMcpCheckout(
  deps: McpCheckoutDeps,
): CheckoutUiState & { result: McpCheckoutQuoteResult | null } {
  const state = useMcpCheckoutState(deps)
  const actions = bindMcpCheckoutActions(state)

  return {
    result: state.result,
    pending: mcpCheckoutPendingForUi(state.pendingStore),
    busy: state.busy,
    error: state.error,
    price: state.price,
    balanceUsdc6: state.balanceUsdc6,
    canSend: state.canSend,
    ...actions,
  }
}