const TOKEN_TTL_MS = 60_000
const tokenCache = new Map<string, { pending: Promise<string | undefined>; expires: number }>()

export function resetProxyTokenCache() {
  tokenCache.clear()
}

/**
 * Fetches the shared proxy token from the same-origin Node server. The token
 * is intentionally not baked into the public bundle: it is read at runtime so
 * changing PROXY_TOKEN does not require a rebuild. Failures are non-fatal —
 * the caller proceeds without the header and the proxy responds 401 if it
 * actually requires a token.
 */
export function fetchProxyToken(
  url: string,
  fetcher: typeof fetch = fetch,
): Promise<string | undefined> {
  const cached = tokenCache.get(url)
  if (cached && Date.now() < cached.expires) {
    return cached.pending
  }

  const pending = loadProxyToken(url, fetcher).catch(() => {
    // A reset or refresh may already have installed a newer request.
    if (tokenCache.get(url)?.pending === pending) tokenCache.delete(url)
    return undefined
  })
  tokenCache.set(url, { pending, expires: Date.now() + TOKEN_TTL_MS })
  return pending
}

async function loadProxyToken(
  url: string,
  fetcher: typeof fetch,
): Promise<string | undefined> {
  const response = await fetcher(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout?.(5000),
  })

  // Only 404 explicitly indicates an installation without a token.
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error()
  const body: unknown = await response.json()
  if (isRecord(body) && typeof body.token === 'string' && body.token.trim()) return body.token
  throw new Error()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
