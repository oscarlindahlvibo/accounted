/**
 * The redirect_uri sent to Skatteverket in the authorize request.
 *
 * Skatteverket only accepts a redirect_uri registered for the OAuth client, and
 * changing the registration is slow. `SKATTEVERKET_OAUTH_REDIRECT_URI` lets an
 * instance use a URI that is already registered, typically one on another host
 * that forwards `code` and `state` here (see the forwarder on app.vi-hem.se).
 * The exchange repeats the URI stored with the flow, so only /authorize reads it.
 *
 * Must be https (http only for localhost). Anything else is ignored with a
 * warning, falling back to the default path under the app URL.
 */
export function resolveSkvRedirectUri(baseUrl: string, override = process.env.SKATTEVERKET_OAUTH_REDIRECT_URI): string {
  const fallback = `${baseUrl}/api/extensions/ext/skatteverket/callback`
  const raw = override?.trim()
  if (!raw) return fallback
  try {
    const url = new URL(raw)
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('not https')
    if (url.search || url.hash || url.username || url.password) throw new Error('has query, fragment or credentials')
    return url.toString()
  } catch (error) {
    console.warn(`SKATTEVERKET_OAUTH_REDIRECT_URI ignored: ${(error as Error).message}`)
    return fallback
  }
}
