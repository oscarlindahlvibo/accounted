import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSkvRedirectUri } from '../lib/redirect-uri'

const base = 'https://accounted.example.se'
const fallback = `${base}/api/extensions/ext/skatteverket/callback`

describe('resolveSkvRedirectUri', () => {
  afterEach(() => vi.restoreAllMocks())

  it('uses the default path under the app URL without an override', () => {
    expect(resolveSkvRedirectUri(base, undefined)).toBe(fallback)
    expect(resolveSkvRedirectUri(base, '   ')).toBe(fallback)
  })

  it('uses a registered https override verbatim', () => {
    expect(resolveSkvRedirectUri(base, 'https://app.vi-hem.se/skatteverket/callback')).toBe('https://app.vi-hem.se/skatteverket/callback')
  })

  it('allows plain http only for localhost', () => {
    expect(resolveSkvRedirectUri(base, 'http://localhost:3000/cb')).toBe('http://localhost:3000/cb')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(resolveSkvRedirectUri(base, 'http://app.vi-hem.se/cb')).toBe(fallback)
  })

  it('ignores malformed overrides and ones carrying a query, fragment or credentials', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const bad of ['not a url', 'https://a.se/cb?x=1', 'https://a.se/cb#f', 'https://u:p@a.se/cb', 'javascript:alert(1)']) {
      expect(resolveSkvRedirectUri(base, bad)).toBe(fallback)
    }
  })
})
