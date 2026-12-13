// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { runDeviceDoctor } from './deviceDoctor'
import { fetchWithRetry } from './httpRetry'
import { testModelConnection } from './modelConnectionTest'
import { OpenAiClientError } from './openAiErrors'

function dispatchViolation(url: string) {
  const event = new Event('securitypolicyviolation') as Event & {
    blockedURI: string
    violatedDirective: string
  }
  event.blockedURI = url
  event.violatedDirective = 'connect-src'
  document.dispatchEvent(event)
}

/**
 * Mirrors what a real browser does: the fetch promise REJECTS first and the
 * `securitypolicyviolation` event is dispatched afterwards, in a later task
 * (measured in Chromium: same millisecond, rejection first). Firing the event
 * before the throw would pass even for code that checks too early.
 */
function cspBlockedFetch(url: string) {
  return vi.fn(async () => {
    setTimeout(() => dispatchViolation(url), 0)
    throw new TypeError('Failed to fetch')
  })
}

describe('fetchWithRetry naming a CSP block', () => {
  it('reports the allowlist problem even though the event arrives after the rejection', async () => {
    const url = 'https://api.moonshot.cn/v1/chat/completions'
    const fetcher = cspBlockedFetch(url)

    const failure = await fetchWithRetry(fetcher as never, url, {}, { retryDelaysMs: [0, 0] }).then(
      () => null,
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(OpenAiClientError)
    expect((failure as Error).message).toContain('Content-Security-Policy')
    // A block never succeeds on retry, so it must not burn the retry budget.
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('still surfaces an ordinary network failure unchanged and retries it', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })

    await expect(
      fetchWithRetry(fetcher as never, 'https://api.openai.com/v1/chat/completions', {}, {
        retryDelaysMs: [0],
      }),
    ).rejects.toThrow(TypeError)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})

describe('testModelConnection naming a CSP block', () => {
  it('says the endpoint is blocked by the allowlist, not that it is offline', async () => {
    const fetcher = cspBlockedFetch('https://api.moonshot.cn/v1/chat/completions')

    const result = await testModelConnection({
      fetcher: fetcher as never,
      modelConfig: {
        baseUrl: 'https://api.moonshot.cn/v1',
        apiKey: 'sk-test',
        model: 'moonshot-v1-8k',
      },
      timeoutMs: 2000,
    })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('Content-Security-Policy')
    expect(result.message).toContain('https://api.moonshot.cn')
  })

  it('keeps the raw error for a failure that was not a CSP block', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })

    const result = await testModelConnection({
      fetcher: fetcher as never,
      modelConfig: {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
        model: 'gpt-x',
      },
      timeoutMs: 2000,
    })

    expect(result).toEqual({ ok: false, message: 'Failed to fetch' })
  })
})

describe('Device Doctor naming a CSP block', () => {
  const baseOptions = {
    connected: false,
    device: null,
    deviceInfo: null,
    isWebUsbSupported: () => true,
  }

  it('replaces the misleading CORS hint with the allowlist explanation', async () => {
    const results = await runDeviceDoctor({
      ...baseOptions,
      modelConfig: { baseUrl: 'https://api.moonshot.cn/v1', apiKey: 'sk-test', model: 'moonshot-v1-8k' },
      fetcher: cspBlockedFetch('https://api.moonshot.cn/v1/models') as never,
    })
    const modelApi = results.find((result) => result.id === 'model_api')

    expect(modelApi?.status).toBe('error')
    expect(modelApi?.detail).toContain('Content-Security-Policy')
    expect(modelApi?.fix).not.toContain('CORS')
    expect(modelApi?.fix).toContain('deployment setting')
  })

  it('keeps the CORS hint for a plain fetch failure', async () => {
    const results = await runDeviceDoctor({
      ...baseOptions,
      modelConfig: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-x' },
      fetcher: vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }) as never,
    })
    const modelApi = results.find((result) => result.id === 'model_api')

    expect(modelApi?.detail).toBe('Failed to fetch')
    expect(modelApi?.fix).toContain('CORS')
  })
})
