import { defineConfig, lazyPlugins, loadEnv } from 'vite-plus'
import type { Plugin } from 'vite-plus'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { POST as directorPost } from './api/director'
import {
  GET as directorAgentInfoGet,
  OPTIONS as directorAgentInfoOptions,
} from './api/director-agent-info'
import { POST as directorQuotePost } from './api/director-quote'
import {
  DELETE as directorSessionsDelete,
  GET as directorSessionsGet,
} from './api/director-sessions'
import { POST as directorTtsPost } from './api/director-tts'
import { GET as generateTaskGet } from './api/generate-task'
import { GET as flowFrameGet, POST as flowFramePost } from './api/flow-frame'
import { POST as flowQuotePost } from './api/flow-quote'
import { POST as flowRunPost } from './api/flow-run'
import { POST as generateImagePost } from './api/generate-image'
import { POST as generateVideoPost } from './api/generate-video'
import { POST as c2paSignPost } from './api/c2pa/sign'
import { POST as c2paCertsPost } from './api/c2pa/certs'
import { POST as c2paCertsChallengePost } from './api/c2pa/certs/challenge'
import { POST as onrampUrlPost } from './api/onramp-url'
import { POST as onrampVerifyPost } from './api/onramp-verify'
import { POST as onrampVerifySubmitPost } from './api/onramp-verify-submit'
import { GET as earnVaultGet } from './api/earn/vault'
import { GET as earnPositionGet } from './api/earn/position'
import { POST as earnDepositPost } from './api/earn/deposit'
import { POST as earnWithdrawPost } from './api/earn/withdraw'
import { GET as earnActionGet } from './api/earn/action'
import { POST as seedancePlanPost } from './api/seedance-plan'
import { POST as seedanceQuotePost } from './api/seedance-quote'
import { POST as seedanceGeneratePost } from './api/seedance-generate'
import { POST as pixelsRenderQuotePost } from './api/pixels-render-quote'
import { POST as pixelsRenderOmniPost } from './api/pixels-render-omni'
import { POST as pixelsRenderVeoPost } from './api/pixels-render-veo'
import { GET as pixelsGenerateTaskGet } from './api/pixels-generate-task'
import { POST as pixelsGenerateCancelPost } from './api/pixels-generate-cancel'
import { POST as pixelsDirectorBatchQuotePost } from './api/pixels-director-batch-quote'
import { POST as pixelsDirectorBatchConfirmPost } from './api/pixels-director-batch-confirm'
import { POST as liveStyleSessionPost } from './api/live-style-session'
import { POST as liveStyleSweepPost } from './api/live-style-sweep'
import { isMipdStoreModule } from './src/vendor/mipd-store-id.ts'
import { resolveContentSecurityPolicyForDeployment } from './content-security-policy.js'

// Stamps public/sw.js with the hashed entry-chunk filename at build time so the service
// worker's CACHE_VERSION — and the sw.js bytes — change on every deploy. Without this the
// SW file is byte-identical across deploys, so registration.update() never detects a new
// version and old cached chunks are never purged. Uses the content hash (not a timestamp)
// so identical builds produce an identical SW and avoid needless update churn.
function serviceWorkerVersionPlugin(): Plugin {
  const placeholder = '__PIXELS_BUILD_ID__'
  let buildId = ''

  return {
    name: 'pixels-sw-version',
    apply: 'build',
    writeBundle(options, bundle) {
      const mainEntry = Object.values(bundle).find(
        (output) => output.type === 'chunk' && output.isEntry && output.name === 'main',
      )
      buildId =
        mainEntry && mainEntry.type === 'chunk'
          ? mainEntry.fileName.replace(/[^a-zA-Z0-9]/g, '-')
          : buildId
    },
    // closeBundle runs after Vite has copied publicDir into the out dir, so dist/sw.js
    // exists here with the placeholder intact.
    closeBundle() {
      if (!buildId) {
        this.warn('serviceWorkerVersionPlugin: no main entry chunk found; sw.js not stamped')
        return
      }
      const swPath = join(fileURLToPath(new URL('./dist', import.meta.url)), 'sw.js')
      const source = readFileSync(swPath, 'utf8')
      if (!source.includes(placeholder)) {
        return
      }
      writeFileSync(swPath, source.replaceAll(placeholder, buildId))
    },
  }
}

// Emits dist/index-adfree.html by stripping the Google AdSense script from the built
// index.html so middleware can serve an ad-free shell to active Creative Pass holders.
function adFreeHtmlPlugin(): Plugin {
  return {
    name: 'pixels-adfree-html',
    apply: 'build',
    closeBundle() {
      const distDir = fileURLToPath(new URL('./dist', import.meta.url))
      const htmlPath = join(distDir, 'index.html')
      const source = readFileSync(htmlPath, 'utf8')
      const stripped = source.replace(
        /<script\b[^>]*src=["']https:\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js[^"']*["'][^>]*>\s*<\/script>\s*/gi,
        '',
      )
      if (stripped === source) {
        this.warn('adFreeHtmlPlugin: AdSense script tag not found in dist/index.html')
      }
      writeFileSync(join(distDir, 'index-adfree.html'), stripped)
    },
  }
}

/** Proxies POST /api/director through the Vercel handler during `vp dev`. */
// fallow-ignore-next-line complexity
async function handleDirectorDevRequest(
  req: import('node:http').IncomingMessage,
  res: import('node:http').ServerResponse,
): Promise<void> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const body = Buffer.concat(chunks)
  const host = req.headers.host ?? 'localhost'
  const abort = new AbortController()
  req.on('close', () => {
    if (!res.writableEnded) abort.abort()
  })

  const request = new Request(`http://${host}${req.url ?? '/api/director'}`, {
    method: 'POST',
    headers: {
      'Content-Type': req.headers['content-type'] ?? 'application/json',
      Accept: req.headers.accept ?? 'text/event-stream, application/json',
    },
    body: body.length > 0 ? body : undefined,
    signal: abort.signal,
  })

  const response = await directorPost(request)
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'transfer-encoding') return
    res.setHeader(key, value)
  })

  if (!response.body) {
    res.end()
    return
  }

  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) res.write(Buffer.from(value))
    }
    res.end()
  } catch (error) {
    if (!abort.signal.aborted) {
      console.error('Director SSE proxy error', error)
      if (!res.headersSent) {
        res.statusCode = 500
      }
      if (!res.writableEnded) res.end()
    }
  } finally {
    reader.releaseLock()
  }
}

// Keep serverless API modules reachable as entries for fallow / Vercel.
void generateTaskGet
void directorSessionsGet
void flowFramePost
void flowQuotePost
void flowRunPost
void generateImagePost
void generateVideoPost
void c2paSignPost
void c2paCertsPost
void c2paCertsChallengePost
void onrampUrlPost
void onrampVerifyPost
void onrampVerifySubmitPost
void seedancePlanPost
void seedanceQuotePost
void seedanceGeneratePost
void pixelsRenderQuotePost
void pixelsRenderOmniPost
void pixelsRenderVeoPost
void pixelsGenerateTaskGet
void pixelsGenerateCancelPost

function sendDevProxyError(
  res: import('node:http').ServerResponse,
  label: string,
  error: unknown,
): void {
  console.error(`${label} API middleware error`, error)
  if (!res.headersSent) {
    res.statusCode = 500
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: `${label} proxy failed` }))
  }
}

// fallow-ignore-next-line complexity
async function proxyEarnDevRequest(
  req: import('node:http').IncomingMessage,
  res: import('node:http').ServerResponse,
  handler: (request: Request) => Promise<Response>,
): Promise<void> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const body = Buffer.concat(chunks)
  const host = req.headers.host ?? 'localhost'
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(key, value)
    else if (Array.isArray(value)) headers.set(key, value.join(', '))
  }
  const request = new Request(`http://${host}${req.url ?? '/'}`, {
    method: req.method ?? 'GET',
    headers,
    body: body.length > 0 && req.method !== 'GET' && req.method !== 'HEAD' ? body : undefined,
  })
  const response = await handler(request)
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })
  res.end(Buffer.from(await response.arrayBuffer()))
}

function directorApiDevPlugin(): Plugin {
  return {
    name: 'pixels-director-api-dev',
    // fallow-ignore-next-line complexity
    configureServer(server) {
      // Vite only injects VITE_* by default; Director needs GOOGLE_/VERTEX_/GCP_ from .env.local.
      const mode = server.config.mode || 'development'
      const loaded = loadEnv(mode, server.config.envDir || process.cwd(), '')
      for (const [key, value] of Object.entries(loaded)) {
        if (process.env[key] === undefined) process.env[key] = value
      }

      // fallow-ignore-next-line complexity
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0]

        if (path === '/api/earn/vault' && req.method === 'GET') {
          void proxyEarnDevRequest(req, res, () => earnVaultGet()).catch((error) => {
            console.error('Earn vault API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Earn vault proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/earn/position' && req.method === 'GET') {
          void proxyEarnDevRequest(req, res, earnPositionGet).catch((error) => {
            console.error('Earn position API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Earn position proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/earn/action' && req.method === 'GET') {
          void proxyEarnDevRequest(req, res, earnActionGet).catch((error) => {
            console.error('Earn action API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Earn action proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/earn/deposit' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, earnDepositPost).catch((error) => {
            console.error('Earn deposit API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Earn deposit proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/earn/withdraw' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, earnWithdrawPost).catch((error) => {
            console.error('Earn withdraw API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Earn withdraw proxy failed' }))
            }
          })
          return
        }

        if (path === '/api/seedance-plan' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, seedancePlanPost).catch((error) => {
            console.error('Seedance plan API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Seedance plan proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/director-quote' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, directorQuotePost).catch((error) => {
            console.error('Director quote API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Director quote proxy failed' }))
            }
          })
          return
        }
        if (
          path === '/api/director-agent-info' &&
          (req.method === 'GET' || req.method === 'OPTIONS')
        ) {
          const handler =
            req.method === 'OPTIONS'
              ? () => Promise.resolve(directorAgentInfoOptions())
              : () => directorAgentInfoGet()
          void proxyEarnDevRequest(req, res, handler).catch((error) => {
            sendDevProxyError(res, 'Director agent info', error)
          })
          return
        }
        if (path === '/api/flow-frame' && (req.method === 'GET' || req.method === 'POST')) {
          const handler = req.method === 'GET' ? flowFrameGet : flowFramePost
          void proxyEarnDevRequest(req, res, handler).catch((error) => {
            sendDevProxyError(res, 'Flow frame', error)
          })
          return
        }
        if (path === '/api/flow-quote' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, flowQuotePost).catch((error) => {
            console.error('Flow quote API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Flow quote proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/flow-run' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, flowRunPost).catch((error) => {
            sendDevProxyError(res, 'Flow run', error)
          })
          return
        }
        if (path === '/api/generate-task' && req.method === 'GET') {
          void proxyEarnDevRequest(req, res, generateTaskGet).catch((error) => {
            sendDevProxyError(res, 'Generate task', error)
          })
          return
        }
        if (path === '/api/live-style-session' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, liveStyleSessionPost).catch((error) => {
            console.error('Live Style session API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Live Style session proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/live-style-sweep' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, liveStyleSweepPost).catch((error) => {
            console.error('Live Style sweep API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Live Style sweep proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/seedance-quote' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, seedanceQuotePost).catch((error) => {
            console.error('Seedance quote API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Seedance quote proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/seedance-generate' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, seedanceGeneratePost).catch((error) => {
            console.error('Seedance generate API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Seedance generate proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/pixels-render-quote' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, pixelsRenderQuotePost).catch((error) => {
            console.error('Pixels render quote API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Pixels render quote proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/pixels-render-omni' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, pixelsRenderOmniPost).catch((error) => {
            sendDevProxyError(res, 'Pixels render omni', error)
          })
          return
        }
        if (path === '/api/pixels-render-veo' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, pixelsRenderVeoPost).catch((error) => {
            console.error('Pixels render veo API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Pixels render veo proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/pixels-generate-task' && req.method === 'GET') {
          void proxyEarnDevRequest(req, res, pixelsGenerateTaskGet).catch((error) => {
            console.error('Pixels generate task API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Pixels generate task proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/pixels-generate-cancel' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, pixelsGenerateCancelPost).catch((error) => {
            console.error('Pixels generate cancel API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Pixels generate cancel proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/pixels-director-batch-quote' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, pixelsDirectorBatchQuotePost).catch((error) => {
            console.error('Pixels director batch quote API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Pixels director batch quote proxy failed' }))
            }
          })
          return
        }
        if (path === '/api/pixels-director-batch-confirm' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, pixelsDirectorBatchConfirmPost).catch((error) => {
            console.error('Pixels director batch confirm API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Pixels director batch confirm proxy failed' }))
            }
          })
          return
        }

        if (
          path === '/api/director-sessions' &&
          (req.method === 'GET' || req.method === 'DELETE')
        ) {
          // Forward all headers — the route needs `Authorization` + `x-pixels-signer`.
          const handler = req.method === 'DELETE' ? directorSessionsDelete : directorSessionsGet
          void proxyEarnDevRequest(req, res, handler).catch((error) => {
            console.error('Director sessions API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Director sessions proxy failed' }))
            }
          })
          return
        }

        if (path === '/api/director-tts' && req.method === 'POST') {
          void proxyEarnDevRequest(req, res, directorTtsPost).catch((error) => {
            console.error('Director TTS API middleware error', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Director TTS proxy failed' }))
            }
          })
          return
        }

        if (req.method !== 'POST' || path !== '/api/director') {
          next()
          return
        }

        void handleDirectorDevRequest(req, res).catch((error) => {
          console.error('Director API middleware error', error)
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: 'Director proxy failed' }))
          } else if (!res.writableEnded) {
            res.end()
          }
        })
      })
    },
  }
}

function vercelSiteHeaders(): Record<string, string> {
  const vercel = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf8')) as {
    headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>
  }
  const site = vercel.headers?.find((entry) => entry.source === '/(.*)')
  return Object.fromEntries((site?.headers ?? []).map((header) => [header.key, header.value]))
}

function contentSecurityPolicyMiddleware(mode: 'dev' | 'preview') {
  const header = mode === 'dev' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy'
  return (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
    response.setHeader(
      header,
      resolveContentSecurityPolicyForDeployment({
        vercelEnv: process.env.VERCEL_ENV,
        gitCommitRef: process.env.VERCEL_GIT_COMMIT_REF,
        pathname,
      }),
    )
    next()
  }
}

function contentSecurityPolicyPlugin(): Plugin {
  return {
    name: 'pixels-content-security-policy',
    configureServer(server) {
      server.middlewares.use(contentSecurityPolicyMiddleware('dev'))
    },
    configurePreviewServer(server) {
      server.middlewares.use(contentSecurityPolicyMiddleware('preview'))
    },
  }
}

const oxlintConfig = JSON.parse(readFileSync(new URL('./.oxlintrc.json', import.meta.url), 'utf8'))
const oxfmtConfig = JSON.parse(readFileSync(new URL('./.oxfmtrc.json', import.meta.url), 'utf8'))
const toolIgnorePatterns = [
  'dist/**',
  'coverage/**',
  'public/**',
  'tmp/**',
  'output/**',
  'scripts/**',
]

/**
 * Package-internal `./store.js` imports do not match a string alias, so the
 * unpatched mipd store still runs in production and throws when a wallet
 * announces a null EIP-6963 detail (`providerDetail.info`).
 */
function mipdStorePatchPlugin(): Plugin {
  const replacement = fileURLToPath(new URL('./src/vendor/mipd-store.js', import.meta.url))
  return {
    name: 'mipd-store-patch',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!isMipdStoreModule(source, importer)) return null
      return replacement
    },
  }
}

/** Vercel's `VERCEL_ENV` is server/build-only; expose a client-safe copy for QA gates. */
function buildViteVercelEnvDefine(_mode: string): Record<string, string> {
  return {
    'import.meta.env.VITE_VERCEL_ENV': JSON.stringify(process.env.VERCEL_ENV ?? ''),
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  define: buildViteVercelEnvDefine(mode),
  lint: {
    ...oxlintConfig,
    ignorePatterns: toolIgnorePatterns,
    options: {
      ...(oxlintConfig.options ?? {}),
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    ...oxfmtConfig,
    // `tsr generate` emits routeTree.gen.ts at 80 cols; oxfmt would rewrap it
    // at 100, so the two rewrite each other on every `npm run routes`.
    ignorePatterns: [...toolIgnorePatterns, 'src/routeTree.gen.ts'],
  },
  staged: {
    '*.{js,ts,tsx,json}': 'vp check --fix',
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // `api/` route tests are Vitest contract tests with every dependency mocked;
    // they just live outside src/ because Vercel routes must. Without this they
    // never ran in CI at all.
    include: ['src/**/*.test.{ts,tsx}', 'api/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      // The floor below is calibrated on src/ only. Route handlers are exercised
      // by their own contract tests, but letting them into the denominator would
      // silently re-scale a ratchet that was measured over the app.
      exclude: ['api/**'],
      // Ratchet floor, not a target: set just below measured coverage
      // (2026-06-10: 50.2% stmts / 43.7% branch / 54.9% funcs / 51.5% lines)
      // so CI fails on regressions. Raise these as coverage grows.
      thresholds: {
        statements: 48,
        branches: 42,
        functions: 52,
        lines: 49,
      },
    },
  },
  plugins: lazyPlugins(() => [
    mipdStorePatchPlugin(),
    react(),
    tailwindcss(),
    serviceWorkerVersionPlugin(),
    adFreeHtmlPlugin(),
    contentSecurityPolicyPlugin(),
    directorApiDevPlugin(),
  ]),
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
    // Keep every UI dependency on the same React dispatcher. This also prevents
    // an optimizer refresh from leaving Radix on a stale React module during HMR.
    dedupe: ['react', 'react-dom'],
  },
  server: {
    port: 5173,
    strictPort: true,
    headers: {
      ...vercelSiteHeaders(),
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
      // Enables the JS self-profiling API (new Profiler(...)) for dev-time
      // performance investigation, e.g. profiling play-start latency.
      'Document-Policy': 'js-profiling',
    },
  },
  preview: {
    headers: {
      ...vercelSiteHeaders(),
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
  },
  build: {
    target: 'esnext',
    sourcemap: true,
    // @mediabunny/ac3 is an intentionally large lazy decoder bundle (~1.1 MB minified).
    // Keep warnings focused on unexpected growth rather than this known outlier.
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      // @tailwindcss/vite does not emit transform sourcemaps yet (Rolldown SOURCEMAP_BROKEN).
      // Suppress until upstream fixes; JS sourcemaps remain enabled via build.sourcemap.
      checks: {
        sourcemapBroken: false,
        pluginTimings: false,
      },
      // Multi-entry: the editor app (index.html) plus the headless render
      // harness (headless.html), a UI-less entry that exposes window.pixels
      // for the Node/Playwright headless render+edit CLI.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        headless: fileURLToPath(new URL('./headless.html', import.meta.url)),
      },
      output: {
        manualChunks: (id) => {
          const normalizedId = id.replaceAll('\\', '/')
          if (normalizedId.endsWith('/src/zod-csp.ts')) {
            return 'zod-csp'
          }
          const isWorkspaceGateShell =
            normalizedId.endsWith('/src/features/workspace-gate/workspace-gate.tsx') ||
            normalizedId.endsWith('/src/features/workspace-gate/workspace-gate-splash.tsx') ||
            normalizedId.endsWith('/src/features/workspace-gate/use-pathname.ts')
          const isAppShellComponent =
            normalizedId.endsWith('/src/components/brand/pixels-logo.tsx') ||
            normalizedId.endsWith('/src/components/ui/accordion.tsx') ||
            normalizedId.endsWith('/src/components/ui/button.tsx') ||
            normalizedId.endsWith('/src/components/ui/button-variants.ts') ||
            normalizedId.endsWith('/src/components/ui/global-tooltip.tsx')

          // Logger must be in its own chunk to avoid circular chunk TDZ errors.
          // Without this, Rollup places it in composition-runtime which has a
          // circular import with media-library, causing "Cannot access before
          // initialization" in production builds.
          if (id.endsWith('src/shared/logging/logger.ts')) {
            return 'core-logger'
          }

          if (
            isAppShellComponent ||
            (normalizedId.includes('/src/routes/') && !normalizedId.includes('.lazy.')) ||
            normalizedId.includes('/src/app/error-boundary') ||
            normalizedId.includes('/src/app/pwa-install-prompt') ||
            isWorkspaceGateShell ||
            (normalizedId.includes('/src/i18n/') &&
              !normalizedId.includes('/src/i18n/locales/partials/'))
          ) {
            return 'app-shell'
          }

          // Timeline bridge modules that re-export UI must live with the UI
          // chunk; otherwise core ends up importing UI, which creates a
          // feature-editing-core <-> feature-editing-ui TDZ cycle at startup.
          if (
            id.includes('/src/features/timeline/contracts/editor.ts') ||
            id.includes('/src/features/timeline/index.ts')
          ) {
            return 'feature-editing-ui'
          }

          // Application feature chunks
          if (normalizedId.includes('/src/infrastructure/gpu-effects/')) {
            return 'gpu-effects'
          }
          if (
            normalizedId.includes('/src/features/media-library/services/media-library-service') ||
            normalizedId.includes('/src/features/media-library/services/file-access')
          ) {
            return 'media-library-service'
          }
          if (
            normalizedId.includes('/src/features/media-library/services/media-analysis-service') ||
            normalizedId.includes('/src/features/media-library/deps/analysis')
          ) {
            return 'media-analysis'
          }
          if (
            normalizedId.includes('/src/features/timeline/components/clip-filmstrip') ||
            normalizedId.includes('/src/features/timeline/components/clip-waveform') ||
            normalizedId.includes('/src/features/timeline/hooks/use-filmstrip') ||
            normalizedId.includes('/src/features/timeline/hooks/use-gif-frames') ||
            normalizedId.includes('/src/features/timeline/hooks/use-waveform') ||
            normalizedId.includes('/src/features/timeline/services/filmstrip-cache') ||
            normalizedId.includes('/src/features/timeline/services/filmstrip-storage') ||
            normalizedId.includes('/src/features/timeline/services/waveform-cache') ||
            normalizedId.includes('/src/features/timeline/services/waveform-opfs-storage') ||
            normalizedId.includes('/src/features/timeline/services/gif-frame-cache') ||
            normalizedId.includes('/src/features/timeline/utils/compound-clip-waveform')
          ) {
            return 'timeline-media-visuals'
          }
          if (
            normalizedId.includes('/src/features/timeline/components/keyframe-graph-panel') ||
            normalizedId.includes('/src/features/timeline/deps/keyframe-editors') ||
            normalizedId.includes('/src/features/keyframes/components/dopesheet-editor') ||
            normalizedId.includes('/src/features/keyframes/components/value-graph-editor')
          ) {
            return 'timeline-keyframe-graph'
          }
          if (
            id.includes('/src/features/timeline/components/bento-layout-dialog') ||
            id.includes('/src/features/timeline/components/reverse-conform-dialog') ||
            id.includes('/src/features/timeline/components/silence-removal-dialog') ||
            id.includes('/src/features/timeline/components/filler-removal-dialog')
          ) {
            return 'timeline-dialogs'
          }
          if (
            id.includes('/src/features/timeline/') ||
            id.includes('/src/features/media-library/')
          ) {
            if (id.includes('/components/')) {
              return 'feature-editing-ui'
            }
            return 'feature-editing-core'
          }
          if (id.includes('/src/features/effects/')) {
            return 'feature-effects'
          }
          // Composition-runtime shares deeply coupled deps with editing-core
          // (timeline stores, keyframes, export utils). Merging them into one
          // chunk eliminates the circular chunk dependency that causes TDZ
          // errors ("Cannot access before initialization") in production builds.
          if (id.includes('/src/features/composition-runtime/')) {
            return 'feature-editing-core'
          }

          // React must be in its own chunk, loaded first to ensure proper initialization
          // This prevents "Cannot set properties of undefined" errors with React 19.2 features
          if (id.includes('node_modules/react-dom')) {
            return 'react-vendor'
          }
          if (id.includes('node_modules/react/')) {
            return 'react-vendor'
          }
          // Router framework
          if (id.includes('@tanstack/react-router')) {
            return 'router-vendor'
          }
          if (normalizedId.includes('sonner')) {
            return 'toast-vendor'
          }
          // State management
          if (id.includes('/node_modules/zustand/') || id.includes('/node_modules/zundo/')) {
            return 'state-vendor'
          }
          // Media processing - loaded on demand
          if (id.includes('@mediabunny/ac3')) {
            return 'media-ac3-decoder'
          }
          if (id.includes('@mediabunny/mp3-encoder')) {
            return 'media-mp3-encoder'
          }
          if (id.includes('/node_modules/mediabunny/')) {
            return 'media-bunny-core'
          }
          if (id.includes('@mediabunny/')) {
            return 'media-processing'
          }
          // Audio/video processing helpers
          if (id.includes('/node_modules/gifuct-js/')) {
            return 'gif-processing'
          }
          // UI framework
          if (id.includes('@radix-ui/')) {
            return 'vendor-ui'
          }
          // Icons - keep lucide-react in separate chunk for better caching
          if (id.includes('lucide-react')) {
            return 'vendor-icons'
          }
          // Animation - keep motion in its own chunk for better caching
          if (
            normalizedId.includes('/node_modules/motion/') ||
            normalizedId.includes('/node_modules/framer-motion/')
          ) {
            return 'vendor-motion'
          }
          return undefined
        },
      },
    },
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: [
      'mediabunny',
      '@mediabunny/ac3',
      '@mediabunny/mp3-encoder',
      '@mediabunny/aac-encoder',
      '@huggingface/transformers',
    ],
    // Pre-bundle the React runtime and root provider together so dependency
    // optimizer refreshes cannot mix old/new dispatchers in a live dev session.
    // Lucide stays explicit to avoid analyzing its full icon graph on startup.
    include: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      '@radix-ui/react-tooltip',
      '@tanstack/react-virtual',
      'lucide-react',
    ],
  },
}))
