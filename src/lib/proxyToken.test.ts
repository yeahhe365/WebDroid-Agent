import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchProxyToken, resetProxyTokenCache } from './proxyToken'

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
}

afterEach(() => {
  resetProxyTokenCache()
  vi.restoreAllMocks()
})

describe('fetchProxyToken', () => {
  it('fetches the token once and caches it', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => jsonResponse({ token: 'letmein' }))

    await expect(fetchProxyToken('/api/proxy-token', fetcher)).resolves.toBe('letmein')
    await expect(fetchProxyToken('/api/proxy-token', fetcher)).resolves.toBe('letmein')

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith(
      '/api/proxy-token',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    )
  })

  it('returns undefined when the server has no token configured', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => jsonResponse({}, { status: 404 }))

    await expect(fetchProxyToken('/api/proxy-token', fetcher)).resolves.toBeUndefined()
    await expect(fetchProxyToken('/api/proxy-token', fetcher)).resolves.toBeUndefined()
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it.each([503, 429, 200])('does not cache a missing token after a %i response', async status => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}, { status }))
      .mockResolvedValueOnce(jsonResponse({ token: 'recovered' }))
    const first = fetchProxyToken('/proxy', fetcher)
    const duplicate = fetchProxyToken('/proxy', fetcher)
    expect(await Promise.all([first, duplicate])).toEqual([undefined, undefined])
    expect(fetcher).toHaveBeenCalledOnce()
    await expect(fetchProxyToken('/proxy', fetcher)).resolves.toBe('recovered')
  })

  it('does not evict a new cached response when an older request fails after a reset', async () => {
    let reject!: (reason: Error) => void
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
      .mockResolvedValueOnce(jsonResponse({ token: 'fresh' }))
    const old = fetchProxyToken('/proxy', fetcher)
    resetProxyTokenCache()
    await expect(fetchProxyToken('/proxy', fetcher)).resolves.toBe('fresh')
    reject(new Error('Offline'))
    await expect(old).resolves.toBeUndefined()
    await expect(fetchProxyToken('/proxy', fetcher)).resolves.toBe('fresh')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('refreshes the token in a long-lived tab after rotation', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100)
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ token: 'first' }))
      .mockResolvedValueOnce(jsonResponse({ token: 'second' }))
    await expect(fetchProxyToken('/proxy', fetcher)).resolves.toBe('first')
    now.mockReturnValue(61_000)
    await expect(fetchProxyToken('/proxy', fetcher)).resolves.toBe('second')
  })

  it('retries after a transient failure instead of caching it', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({ token: 'letmein' }))

    await expect(fetchProxyToken('/api/proxy-token', fetcher)).resolves.toBeUndefined()
    await expect(fetchProxyToken('/api/proxy-token', fetcher)).resolves.toBe('letmein')

    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
