// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { testModelConnection, type ModelConnectionTestOptions } from './modelConnectionTest'
import type { ModelConfig } from './openAiTypes'

const baseConfig: ModelConfig = {
  apiKey: 'sk-test',
  baseUrl: 'https://api.example.com/v1',
  model: 'vision-model',
  provider: 'custom',
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('testModelConnection', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('posts a tiny chat completion directly when no proxy is configured', async () => {
    const fetcher = vi.fn(async (_input: string, _init?: RequestInit) => {
      void _input
      void _init
      return jsonResponse({ choices: [] })
    })

    const result = await testModelConnection({ fetcher, modelConfig: baseConfig })

    expect(result).toEqual({ ok: true, message: 'vision-model' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe('https://api.example.com/v1/chat/completions')
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer sk-test',
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      model: 'vision-model',
      max_tokens: 1,
      stream: false,
    })
  })

  it('uses the proxy path and token for OpenAI Responses models', async () => {
    const fetcher = vi.fn(async (_input: string, _init?: RequestInit) => {
      void _input
      void _init
      return jsonResponse({ output: [] })
    })

    const result = await testModelConnection({
      fetcher,
      modelConfig: { ...baseConfig, provider: 'openai' },
      proxyToken: 'secret',
      proxyUrl: 'http://localhost:8787/api/openai/chat/completions',
    })

    expect(result.ok).toBe(true)
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe('http://localhost:8787/api/openai/chat/completions')
    expect((init as RequestInit).headers).toMatchObject({ 'x-proxy-token': 'secret' })
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      baseUrl: baseConfig.baseUrl,
      apiKey: 'sk-test',
      path: '/responses',
      payload: { max_output_tokens: 16 },
    })
  })

  it.each([
    ['HTML', '<!doctype html><title>Login</title>'],
    ['an empty response', ''],
    ['unrelated JSON', '{"ok":true}'],
    ['a different model protocol', '{"candidates":[]}'],
    ['a malformed result', '{"choices":"no"}'],
  ])('rejects HTTP 200 with %s', async (_name, body) => {
    const result = await testModelConnection({
      fetcher: async () => new Response(body),
      modelConfig: baseConfig,
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('Base URL')
  })

  it('recognizes an error envelope even with a successful HTTP status', async () => {
    const result = await testModelConnection({
      fetcher: async () => jsonResponse({ output: [], error: { message: 'No such model' } }),
      modelConfig: { ...baseConfig, provider: 'openai' },
    })
    expect(result).toEqual({ ok: false, message: 'No such model' })
  })

  it('accepts an incomplete Responses probe when its tiny token budget was exhausted', async () => {
    const result = await testModelConnection({
      fetcher: async () => jsonResponse({
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        error: null,
        output: [],
      }),
      modelConfig: { ...baseConfig, provider: 'openai' },
    })
    expect(result.ok).toBe(true)
  })

  it('cancels the fetch and resolves even if the transport ignores cancellation', async () => {
    const controller = new AbortController()
    const fetcher = vi.fn<NonNullable<ModelConnectionTestOptions['fetcher']>>(
      () => new Promise(() => {}),
    )
    const request = testModelConnection({ fetcher, modelConfig: baseConfig, signal: controller.signal })
    controller.abort()
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect((await request).ok).toBe(false)
  })

  it('keeps the timeout active while reading the body', async () => {
    vi.useFakeTimers()
    const response = jsonResponse({ choices: [] })
    const read = vi.spyOn(response, 'json').mockReturnValue(new Promise(() => {}))
    const request = testModelConnection({
      fetcher: async () => response,
      modelConfig: baseConfig,
      timeoutMs: 25,
    })
    await vi.advanceTimersByTimeAsync(30)
    expect(read).toHaveBeenCalledTimes(1)
    expect(await request).toEqual({ ok: false, message: 'Model connection test timed out after 25ms.' })
  })

  it('does not start a request after the test was cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetcher = vi.fn(async () => jsonResponse({ choices: [] }))
    const result = await testModelConnection({ fetcher, modelConfig: baseConfig, signal: controller.signal })
    expect(result.ok).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('returns the provider error without throwing', async () => {
    const fetcher = vi.fn(async (_input: string, _init?: RequestInit) => {
      void _input
      void _init
      return jsonResponse({ error: { message: 'Invalid API key' } }, 401)
    })

    const result = await testModelConnection({ fetcher, modelConfig: baseConfig })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('Invalid API key')
  })

  it('uses the Gemini generateContent endpoint', async () => {
    const fetcher = vi.fn(async (_input: string, _init?: RequestInit) => {
      void _input
      void _init
      return jsonResponse({ candidates: [] })
    })

    const result = await testModelConnection({
      fetcher,
      modelConfig: {
        ...baseConfig,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        provider: 'gemini',
        model: 'gemini-3.5-flash',
      },
    })

    expect(result.ok).toBe(true)
    const [url] = fetcher.mock.calls[0]
    expect(url).toContain('/models/gemini-3.5-flash:generateContent?key=sk-test')
  })
})
