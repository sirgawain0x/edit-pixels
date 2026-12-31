import { expect, it } from 'vitest'
import { decideAppUpdate, getBuildAssetSignature } from './app-update'

function signature(html: string) {
  return getBuildAssetSignature(new DOMParser().parseFromString(html, 'text/html'))
}

const current = signature('<script type="module" src="/assets/main-a.js"></script>')
const next = signature('<script type="module" src="/assets/main-b.js"></script>')

it('activates a waiting worker silently after reload even with extra editor CSS', () => {
  const editor = signature(
    '<link rel="stylesheet" href="/editor.css"><script type="module" src="/assets/main-b.js"></script>',
  )
  expect(decideAppUpdate(editor, next, null)).toBe('activate')
})

it('prompts once per accepted build and still detects later releases', () => {
  expect(decideAppUpdate(current, next, null)).toBe('prompt')
  expect(decideAppUpdate(current, next, next)).toBe('ignore')
  expect(decideAppUpdate(current, next, 'older')).toBe('prompt')
})

it('ignores a response without an app entry point', () => {
  expect(decideAppUpdate(current, signature('<html>Offline</html>'), null)).toBe('ignore')
})
