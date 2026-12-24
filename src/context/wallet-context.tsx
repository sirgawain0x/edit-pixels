import { toast } from 'sonner'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  usePrivy,
  useWallets,
  getEmbeddedConnectedWallet,
  type ConnectedWallet,
  type User,
  PrivyProvider,
} from '@privy-io/react-auth'
import {
  createSmartWalletClient,
  alchemyWalletTransport,
  type SmartWalletClient as AlchemySmartWalletClient,
} from '@alchemy/wallet-apis'
import { DefaultAddress, predictModularAccountV2Address } from '@alchemy/smart-accounts'
import type { SwapActions } from '@alchemy/wallet-apis/experimental'
import { boundSmartAccountAddress } from '@/context/bound-smart-account-address'
import { bindSwapActionsToSmartAccount } from '@/hooks/smart-wallet-swap-quote'
import {
  createWalletClient,
  custom,
  isAddressEqual,
  type Chain,
  type WalletClient,
  type Address,
} from 'viem'
import { resolvePrivyApiUrl } from '@/config/privy-api-url'
import { PIXELS_SMART_ACCOUNT_SALT, PIXELS_SMART_ACCOUNT_TYPE } from '@/config/pixels-smart-account'
import { getAlchemyProxyUrl } from '@/config/alchemy'
import { DEFAULT_CHAIN, getChainById } from '@/config/chains'

type SmartWalletClient = AlchemySmartWalletClient & SwapActions

export type SmartAccountStatus = 'idle' | 'pending' | 'ready' | 'error'

const SMART_ACCOUNT_REQUEST_TIMEOUT_MS = 30_000

export interface WalletContextValue {
  ready: boolean
  authenticated: boolean
  /** True when VITE_PRIVY_APP_ID is set and PrivyProvider is active. */
  configured: boolean
  connect: () => void
  disconnect: () => Promise<void>
  /** Clears the Privy session and opens login again (not connectWallet on an existing session). */
  reauthenticate: () => Promise<void>
  wallet: ConnectedWallet | null
  /** Alchemy ERC-4337 smart account — used for balances, onramp, and on-chain ops. */
  account: Address | undefined
  /** Privy signer EOA (embedded or external wallet). */
  signerAddress: Address | undefined
  smartAccountStatus: SmartAccountStatus
  /** True while Alchemy smart account provisioning is in flight. */
  isProvisioningSmartAccount: boolean
  retrySmartAccount: () => void
  user: User | null
  walletClient: WalletClient | null
  smartWalletClient: SmartWalletClient | null
  chain: Chain
  switchChain: (chainId: number) => Promise<void>
  isConnecting: boolean
  error: Error | null
  getAccessToken: () => Promise<string | null>
}

const WalletContext = createContext<WalletContextValue | undefined>(undefined)

export function useWalletContext(): WalletContextValue {
  const ctx = useContext(WalletContext)
  if (!ctx) {
    throw new Error('useWalletContext must be used within WalletProvider')
  }
  return ctx
}

const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID
const PRIVY_CLIENT_ID = import.meta.env.VITE_PRIVY_CLIENT_ID
const PRIVY_API_URL = resolvePrivyApiUrl()
const isPrivyConfigured = Boolean(PRIVY_APP_ID)

function WalletContextInner({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout, connectWallet, getAccessToken } = usePrivy()
  const { wallets, ready: walletsReady } = useWallets()
  const [walletClient, setWalletClient] = useState<WalletClient | null>(null)
  const [provisionedAccount, setProvisionedAccount] = useState<{
    client: AlchemySmartWalletClient
    address: Address
  }>()
  const [smartAccountStatus, setSmartAccountStatus] = useState<SmartAccountStatus>('idle')
  const [smartAccountRetryKey, setSmartAccountRetryKey] = useState(0)
  const [chain, setChain] = useState<Chain>(DEFAULT_CHAIN)
  const [isConnecting, setIsConnecting] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  const activeWallet = useMemo<ConnectedWallet | null>(() => {
    if (!walletsReady || !wallets.length) return null
    const embedded = getEmbeddedConnectedWallet(wallets)
    return embedded ?? wallets[0] ?? null
  }, [wallets, walletsReady])

  const signerAddress =
    authenticated && activeWallet ? (activeWallet.address as Address) : undefined

  useEffect(() => {
    let cancelled = false
    async function syncWalletClient() {
      if (!activeWallet || !authenticated) {
        setWalletClient(null)
        return
      }
      setIsConnecting(true)
      setError(null)
      try {
        const provider = await activeWallet.getEthereumProvider()
        const client = createWalletClient({
          account: activeWallet.address as Address,
          chain,
          transport: custom(provider),
        })
        if (cancelled) return
        setWalletClient(client)
        const walletChainId = parseInt(activeWallet.chainId, 10)
        if (walletChainId && walletChainId !== chain.id) {
          const known = getChainById(walletChainId)
          if (known) setChain(known)
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)))
      } finally {
        if (!cancelled) setIsConnecting(false)
      }
    }
    void syncWalletClient()
    return () => {
      cancelled = true
    }
  }, [activeWallet, activeWallet?.chainId, authenticated, chain])

  // Single smart wallet client — requestAccount runs on this instance so internal
  // account state stays aligned with prepareCalls/sendCalls (avoids EIP-7702).
  const coreSmartWalletClient = useMemo<AlchemySmartWalletClient | null>(() => {
    if (
      !signerAddress ||
      walletClient?.account?.address !== signerAddress ||
      walletClient.chain?.id !== chain.id
    )
      return null
    return createSmartWalletClient({
      transport: alchemyWalletTransport({
        url: getAlchemyProxyUrl('wallet'),
        fetchFn: async (input, init) => {
          const token = await getAccessToken()
          const headers = new Headers(init?.headers)
          if (token) headers.set('Authorization', `Bearer ${token}`)
          return fetch(input, { ...init, headers, credentials: 'same-origin' })
        },
      }),
      chain,
      signer: walletClient as never,
    })
  }, [walletClient, chain, signerAddress, getAccessToken])

  const smartAccountAddress = boundSmartAccountAddress(provisionedAccount, coreSmartWalletClient)

  useEffect(() => {
    if (!ready) return
    const AD_FREE_COOKIE_RE = /(?:^|;\s*)crtv_ad_free=1(?:;|$)/
    if (!authenticated || !user?.id) {
      if (AD_FREE_COOKIE_RE.test(document.cookie)) {
        void fetch('/api/ad-free-sync', { method: 'DELETE', credentials: 'same-origin' }).catch(
          () => undefined,
        )
      }
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const token = await getAccessToken()
        if (!token || cancelled) return
        await fetch('/api/ad-free-sync', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            smartAccountAddress: smartAccountAddress ?? undefined,
          }),
          credentials: 'same-origin',
        })
      } catch {
        // Non-fatal: keep normal experience on transient error.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [ready, authenticated, user?.id, smartAccountAddress, getAccessToken])

  const smartWalletClient = useMemo<SmartWalletClient | null>(() => {
    if (!coreSmartWalletClient) return null
    return coreSmartWalletClient.extend((client) =>
      bindSwapActionsToSmartAccount(client, smartAccountAddress),
    ) as SmartWalletClient
  }, [coreSmartWalletClient, smartAccountAddress])

  useEffect(() => {
    if (!coreSmartWalletClient || !signerAddress) {
      setProvisionedAccount(undefined)
      setSmartAccountStatus('idle')
      return
    }
    let cancelled = false
    let timeoutId: number | undefined
    setProvisionedAccount(undefined)
    setSmartAccountStatus('pending')
    void (async () => {
      try {
        const smartAccount = await Promise.race([
          coreSmartWalletClient.requestAccount({
            signerAddress,
            creationHint: {
              accountType: PIXELS_SMART_ACCOUNT_TYPE,
              salt: PIXELS_SMART_ACCOUNT_SALT,
              createAdditional: true,
            },
          }),
          new Promise<never>((_, reject) => {
            timeoutId = window.setTimeout(
              () => reject(new Error('Smart account provisioning timed out')),
              SMART_ACCOUNT_REQUEST_TIMEOUT_MS,
            )
          }),
        ])
        if (!cancelled) {
          const expectedAddress = predictModularAccountV2Address({
            factoryAddress: DefaultAddress.MAV2_FACTORY,
            implementationAddress: DefaultAddress.SMAV2_BYTECODE,
            type: 'SMA',
            ownerAddress: signerAddress,
            salt: PIXELS_SMART_ACCOUNT_SALT,
          })
          if (!isAddressEqual(smartAccount.address, expectedAddress)) {
            throw new Error('Smart wallet address does not match the Pixels wallet for this signer')
          }
          setProvisionedAccount({
            client: coreSmartWalletClient,
            address: smartAccount.address,
          })
          setSmartAccountStatus('ready')
          setError(null)
        }
      } catch (e) {
        if (!cancelled) {
          setProvisionedAccount(undefined)
          setSmartAccountStatus('error')
          setError(e instanceof Error ? e : new Error(String(e)))
        }
      } finally {
        window.clearTimeout(timeoutId)
      }
    })()
    return () => {
      cancelled = true
      setProvisionedAccount(undefined)
    }
  }, [coreSmartWalletClient, signerAddress, smartAccountRetryKey])

  const retrySmartAccount = useCallback(() => {
    setError(null)
    setSmartAccountStatus('idle')
    setSmartAccountRetryKey((key) => key + 1)
  }, [])

  const connect = useCallback(() => {
    setError(null)
    if (authenticated) {
      connectWallet()
    } else {
      login()
    }
  }, [authenticated, connectWallet, login])

  const disconnect = useCallback(async () => {
    setError(null)
    await logout()
  }, [logout])

  const reauthenticate = useCallback(async () => {
    setError(null)
    await logout()
    login()
  }, [logout, login])

  const switchChain = useCallback(
    async (chainId: number) => {
      if (!activeWallet) return
      await activeWallet.switchChain(chainId)
    },
    [activeWallet],
  )

  const walletReady = ready && walletsReady
  const isProvisioningSmartAccount = smartAccountStatus === 'pending'

  const value = useMemo(
    () => ({
      ready: walletReady,
      authenticated,
      configured: true,
      connect,
      disconnect,
      reauthenticate,
      wallet: activeWallet,
      account: smartAccountAddress,
      signerAddress,
      smartAccountStatus,
      isProvisioningSmartAccount,
      retrySmartAccount,
      user,
      walletClient,
      smartWalletClient,
      chain,
      switchChain,
      isConnecting,
      error,
      getAccessToken,
    }),
    [
      walletReady,
      authenticated,
      connect,
      disconnect,
      reauthenticate,
      activeWallet,
      smartAccountAddress,
      signerAddress,
      smartAccountStatus,
      isProvisioningSmartAccount,
      retrySmartAccount,
      user,
      walletClient,
      smartWalletClient,
      chain,
      switchChain,
      isConnecting,
      error,
      getAccessToken,
    ],
  )

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
}

export function WalletProvider({ children }: { children: ReactNode }) {
  if (!isPrivyConfigured) {
    // Render a stub provider so the app can still run without Privy configured
    // (local/offline dev flows).
    const stubValue: WalletContextValue = {
      ready: true,
      authenticated: false,
      configured: false,
      connect: () => {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('pixels:ensure-toaster'))
        }
        // Sonner is already in the app shell chunk; static import avoids ineffective dynamic import.
        toast.error('Wallet auth is not configured', {
          description: 'Set VITE_PRIVY_APP_ID (and VITE_PRIVY_CLIENT_ID) to enable connect.',
        })
      },
      disconnect: async () => {},
      reauthenticate: async () => {},
      wallet: null,
      account: undefined,
      signerAddress: undefined,
      smartAccountStatus: 'idle',
      isProvisioningSmartAccount: false,
      retrySmartAccount: () => {},
      user: null,
      walletClient: null,
      smartWalletClient: null,
      chain: DEFAULT_CHAIN,
      switchChain: async () => {},
      isConnecting: false,
      error: null,
      getAccessToken: async () => null,
    }
    return <WalletContext.Provider value={stubValue}>{children}</WalletContext.Provider>
  }

  return (
    <PrivyProvider
      appId={PRIVY_APP_ID as string}
      clientId={PRIVY_CLIENT_ID}
      {...(PRIVY_API_URL ? { apiUrl: PRIVY_API_URL } : {})}
      config={{
        loginMethods: ['wallet', 'email', 'google', 'farcaster'],
        appearance: {
          accentColor: '#676FFF',
          theme: 'dark',
          showWalletLoginFirst: true,
        },
        embeddedWallets: {
          ethereum: {
            createOnLogin: 'users-without-wallets',
          },
        },
      }}
    >
      <WalletContextInner>{children}</WalletContextInner>
    </PrivyProvider>
  )
}
