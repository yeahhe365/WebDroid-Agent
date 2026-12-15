import { describe, expect, it, vi } from 'vitest'
import { describeBaseUrlProblem, isValidBaseUrl } from './baseUrlValidation'
import { createOpenAiClient } from './openAiClient'
import { runDeviceDoctor } from './deviceDoctor'
import { testModelConnection } from './modelConnectionTest'

describe('describeBaseUrlProblem', () => {
  it('accepts absolute http and https URLs', () => {
    expect(describeBaseUrlProblem('https://api.openai.com/v1')).toBeNull()
    expect(describeBaseUrlProblem('http://localhost:8080/v1')).toBeNull()
    expect(describeBaseUrlProblem('  https://api.openai.com/v1/  ')).toBeNull()
  })

  it('rejects a missing scheme and suggests the URL the user probably meant', () => {
    const problem = describeBaseUrlProblem('api.openai.com/v1')

    expect(problem).toContain('http:// or https://')
    expect(problem).toContain('https://api.openai.com/v1')
  })

  it('rejects anything that is not an absolute URL', () => {
    expect(describeBaseUrlProblem('')).toContain('required')
    expect(describeBaseUrlProblem('   ')).toContain('required')
    // Not guessable as a URL at all, so it gets the generic message rather than a hint.
    expect(describeBaseUrlProblem('not a url')).toContain('not a valid absolute URL')
  })

  it('rejects non-http schemes instead of handing them to fetch', () => {
    expect(describeBaseUrlProblem('javascript:alert(1)')).toContain('http or https')
    expect(describeBaseUrlProblem('file:///etc/passwd')).toContain('http or https')
  })

  it('agrees with isValidBaseUrl', () => {
    expect(isValidBaseUrl('https://api.openai.com/v1')).toBe(true)
    expect(isValidBaseUrl('api.openai.com/v1')).toBe(false)
  })
})

describe('Test connection with a relative Base URL', () => {
  it('explains the mistake and never sends the API key to this origin', async () => {
    // Previously the URL became relative, so the request went to the app's own host
    // with `Authorization: Bearer <key>` attached, and the host's 404 was reported as
    // "Model API failed with 404".
    const fetcher = vi.fn()

    const result = await testModelConnection({
      fetcher: fetcher as never,
      modelConfig: { baseUrl: 'api.openai.com/v1', apiKey: 'sk-secret', model: 'gpt-4o' },
      timeoutMs: 2000,
    })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('http:// or https://')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('still sends the request for a valid absolute Base URL', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }))

    const result = await testModelConnection({
      fetcher: fetcher as never,
      modelConfig: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-secret', model: 'gpt-4o' },
      timeoutMs: 2000,
    })

    expect(result.ok).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('the agent run path with a relative Base URL', () => {
  it('refuses before fetching, so the key never reaches this origin', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const client = createOpenAiClient(fetcher)

    await expect(
      client.completeAction({
        baseUrl: 'api.openai.com/v1',
        apiKey: 'sk-secret',
        model: 'gpt-4o',
        task: 'do something',
        screenshotDataUrl: 'data:image/png;base64,abc',
        screen: { width: 10, height: 20 },
      }),
    ).rejects.toThrow(/http:\/\/ or https:\/\//)

    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('Device Doctor with a relative Base URL', () => {
  it('reports the problem instead of posting the key to this origin', async () => {
    // This check used a plain fetch with an Authorization header, so a relative Base
    // URL sent the key to whoever serves the page.
    const fetcher = vi.fn()

    const results = await runDeviceDoctor({
      connected: false,
      device: null,
      deviceInfo: null,
      isWebUsbSupported: () => true,
      modelConfig: { baseUrl: 'api.openai.com/v1', apiKey: 'sk-secret', model: 'gpt-4o' },
      fetcher: fetcher as never,
    })
    const modelApi = results.find((result) => result.id === 'model_api')

    expect(modelApi?.status).toBe('error')
    expect(modelApi?.detail).toContain('http:// or https://')
    expect(modelApi?.fix).toContain('http://')
    expect(fetcher).not.toHaveBeenCalled()
  })
})
