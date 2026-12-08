/**
 * Applies Zod jitless mode via the same global state as `config({ jitless: true })`
 * from `zod/v4/core`. Implemented without importing Zod so this file can load in the
 * dedicated `zod-csp` chunk before the app-shell bundle.
 */
type ZodGlobalConfig = { jitless?: boolean }

const zodGlobal = globalThis as typeof globalThis & {
  __zod_globalConfig?: ZodGlobalConfig
}

zodGlobal.__zod_globalConfig ??= {}
zodGlobal.__zod_globalConfig.jitless = true
