export function getBuildAssetSignature(documentToInspect: Document): string {
  // Build identity is the entry module script (e.g. /assets/main-[hash].js); its content
  // hash changes on every deploy. We deliberately IGNORE <link rel="stylesheet"> tags:
  // route/feature CSS is code-split and injected into the live DOM at runtime, so an
  // editor session accumulates stylesheet links that the pristine server HTML never has.
  // Comparing those made checkForAppShellUpdate fire a false "new version" toast on every
  // editor load. Dynamic import()s inject <link rel="modulepreload">, never <script>, so
  // the module-script set stays stable for a given build.
  const scriptPaths = Array.from(
    documentToInspect.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'),
  ).map((element) => new URL(element.src, window.location.href).pathname)

  return scriptPaths.length ? JSON.stringify(scriptPaths.sort()) : ''
}

export function decideAppUpdate(current: string, next: string, accepted: string | null) {
  if (!current || !next) return 'ignore'
  if (current === next) return 'activate'
  return next === accepted ? 'ignore' : 'prompt'
}
