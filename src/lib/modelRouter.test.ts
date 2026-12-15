import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createModelRouter, fallbackProblem, modelLabel, wrapModelClient } from './modelRouter'
import { createOpenAiClient } from './openAiClient'
import { createGeminiClient } from './geminiClient'
import { OpenAiClientError } from './openAiErrors'
import { readUsage, setRates, summarizeUsage } from './usageStats'
import type { CompletionRequest } from './openAiTypes'

const primary: CompletionRequest = {
  provider: 'custom', model: 'main', baseUrl: 'https://primary.example/v1', apiKey: 'primary-key', task: 'private task',
  screenshotDataUrl: 'data:image/png;base64,private', screen: { width: 100, height: 120 },
}
const backup = { provider: 'gemini', model: 'backup', baseUrl: 'https://other.example/v1', apiKey: 'other-key' } as const
const timedOut = new OpenAiClientError('OpenAI request timed out after 20ms.')

beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()))
afterEach(() => vi.unstubAllGlobals())

describe('model failover', () => {
  it('does not count a final answer cancelled while the proxy was loading', async () => {
    const controller = new AbortController()
    let suspended = false
    const fetcher = vi.fn<typeof fetch>()
    const client = wrapModelClient(createOpenAiClient(fetcher, {
      proxyUrl: '/local', proxyTokenProvider: async () => { suspended = true; return undefined },
    }), { router: createModelRouter(), createClient: vi.fn() })
    await expect(client.completeFinalResponse!({
      ...primary, signal: controller.signal,
      beforeSend: () => {
        if (suspended) controller.abort()
        controller.signal.throwIfAborted()
      },
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).not.toHaveBeenCalled()
    expect((await readUsage()).rows).toEqual([])
  })

  it('rechecks before a compatibility retry when a gateway rejects streaming usage', async () => {
    let suspended = false
    const fetcher = vi.fn(async () => {
      suspended = true
      return Response.json({ error: { message: 'Invalid stream_options' } }, { status: 400 })
    })
    const client = wrapModelClient(createOpenAiClient(fetcher), { router: createModelRouter(), createClient: vi.fn() })
    await expect(client.completeAction({
      ...primary, stream: true, beforeSend: () => { if (suspended) throw new DOMException('Suspended', 'AbortError') },
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledOnce()
    await vi.waitFor(async () => expect(summarizeUsage(await readUsage(), 1).totals).toMatchObject({ calls: 1, requests: 1 }))
  })

  it('counts all HTTP receipts once across exhausted retries and fallback', async () => {
    const router = createModelRouter()
    expect(router.authorize(primary, backup)).toBe(true)
    const failed = vi.fn(async () => Response.json({ usage: { prompt_tokens: 10, completion_tokens: 2 } }, { status: 429 }))
    const main = createOpenAiClient(failed, { retryDelaysMs: [0, 0] })
    const onUsage = vi.fn()
    const client = wrapModelClient(main, { router, createClient: () => createGeminiClient(async () => Response.json({
      candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 4 },
    })) })
    await expect(client.completeAction({ ...primary, onUsage })).resolves.toBe('ok')
    expect(failed).toHaveBeenCalledTimes(3)
    expect(onUsage).toHaveBeenCalledTimes(4)
    await setRates(modelLabel(primary), { input: 1, output: 2 })
    await setRates(modelLabel(backup), { input: 5, output: 10 })
    const { models, totals } = summarizeUsage(await readUsage(), 1)
    expect(totals).toMatchObject({ calls: 2, requests: 4, tokens: 60, incomplete: 0, missing: 0, partial: false })
    expect(totals.cost).toBeCloseTo(0.000182, 10)
    expect(models[0]).toMatchObject({ model: modelLabel(primary), calls: 1, requests: 3, totalTokens: 36 })
    expect(models[1]).toMatchObject({ model: modelLabel(backup), calls: 1, requests: 1, totalTokens: 24 })
  })

  it('preserves the reported input and flags incomplete receipts even after valid retries', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Network unavailable'))
      .mockResolvedValueOnce(Response.json({ usage: { prompt_tokens: 50 } }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 12, completion_tokens: 0 } }))
    const client = wrapModelClient(createOpenAiClient(fetcher, { retryDelaysMs: [0, 0] }), {
      router: createModelRouter(), createClient: vi.fn(),
    })
    await expect(client.completeAction(primary)).resolves.toBe('ok')
    await setRates(modelLabel(primary), { input: 1, output: 5 })
    expect(summarizeUsage(await readUsage(), 1).totals).toMatchObject({
      calls: 1, requests: 3, incomplete: 2, missing: 0, tokens: 62, partial: true, cost: 0.000062,
    })
  })

  it('counts the stream_options compatibility retry and cumulative stream usage once each', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { message: 'Invalid stream_options' }, usage: { prompt_tokens: 6, completion_tokens: 0 } }, { status: 400 }))
      .mockResolvedValueOnce(new Response([
        'data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":5,"completion_tokens":1}}',
        'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}',
        'data: [DONE]', '',
      ].join('\n\n')))
    const onUsage = vi.fn()
    const client = wrapModelClient(createOpenAiClient(fetcher), { router: createModelRouter(), createClient: vi.fn() })
    await expect(client.completeAction({ ...primary, stream: true, onUsage })).resolves.toBe('ok')
    expect(onUsage).toHaveBeenCalledTimes(2)
    await vi.waitFor(async () => expect(summarizeUsage(await readUsage(), 1).totals).toMatchObject({
      calls: 1, requests: 2, incomplete: 0, tokens: 14,
    }))
  })

  it('counts both providers, respects the existing callbacks and passes the backup its own options only', async () => {
    const router = createModelRouter()
    expect(router.authorize(primary, backup)).toBe(true)
    const onUsage = vi.fn()
    const onFallback = vi.fn()
    const first = createOpenAiClient(async () => Response.json({ usage: { input_tokens: 10 } }, { status: 429 }), { retryDelaysMs: [] })
    const send = vi.fn<typeof fetch>(async () => Response.json({
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6, totalTokenCount: 18 },
    }))
    const client = wrapModelClient(first, { router, onFallback, createClient: () => createGeminiClient(send) })
    await expect(client.completeAction({ ...primary, onUsage, reasoningEffort: 'high' })).resolves.toBe('ok')
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toContain('other.example/v1/models/backup:generateContent?key=other-key')
    expect(JSON.stringify(send.mock.calls)).not.toContain(primary.apiKey)
    expect(JSON.parse(String(send.mock.calls[0][1]?.body)).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'minimal' })
    expect(onFallback).toHaveBeenCalledWith('gemini · backup')
    expect(onUsage).toHaveBeenCalledTimes(2)
    await vi.waitFor(async () => {
      const data = await readUsage()
      expect(summarizeUsage(data, 1).totals).toMatchObject({ calls: 2, tokens: 28, missing: 0 })
      expect(JSON.stringify(data)).not.toMatch(/example|private|key|task/)
    })
  })

  it.each([timedOut, new OpenAiClientError('Model API failed with 503.')])('supports repairs and final answers, failing over once per request', async error => {
    const router = createModelRouter()
    router.authorize(primary, backup)
    const reject = vi.fn(async () => { throw error })
    const success = vi.fn(async () => 'ok')
    const client = wrapModelClient({ completeAction: reject, repairAction: reject, completeFinalResponse: reject }, {
      router, createClient: () => ({ completeAction: reject, repairAction: success, completeFinalResponse: success }),
    })
    await expect(client.completeAction(primary)).rejects.toBe(error)
    expect(reject).toHaveBeenCalledTimes(2)
    await expect(client.repairAction!({ ...primary, invalidOutput: '{}', validationError: 'required' })).resolves.toBe('ok')
    await expect(client.completeFinalResponse!(primary)).resolves.toBe('ok')
    expect(success).toHaveBeenCalledTimes(2)
  })

  it.each([new DOMException('cancelled', 'AbortError'), new TypeError('Failed to fetch'),
    new OpenAiClientError('Model API failed with 401: 429'), new OpenAiClientError('Model stream ended before completion.')])(
    'does not resend after a non-transport error (%s)', async error => {
      const router = createModelRouter()
      router.authorize(primary, backup)
      const createClient = vi.fn()
      const client = wrapModelClient({ completeAction: async () => { throw error } }, { router, createClient })
      await expect(client.completeAction(primary)).rejects.toBe(error)
      expect(createClient).not.toHaveBeenCalled()
    },
  )

  it('never relays an in-flight primary request when the user stops the run', async () => {
    const router = createModelRouter()
    const controller = new AbortController()
    router.authorize(primary, backup)
    const createClient = vi.fn()
    const client = wrapModelClient({ completeAction: async () => {
      controller.abort()
      throw timedOut
    } }, { router, createClient })
    await expect(client.completeAction({ ...primary, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('scopes consent to this page and the original primary credentials only', async () => {
    const router = createModelRouter()
    router.authorize(primary, backup)
    expect(router.current(primary)?.primary).not.toHaveProperty('task')
    expect(createModelRouter().current(primary)).toBeUndefined()
    const createClient = vi.fn()
    const client = wrapModelClient({ completeAction: async () => { throw timedOut } }, { router, createClient })
    await expect(client.completeAction({ ...primary, apiKey: 'next-key' })).rejects.toBe(timedOut)
    router.bind({ ...primary, model: 'new' })
    await expect(client.completeAction(primary)).rejects.toBe(timedOut)
    expect(createClient).not.toHaveBeenCalled()
  })

  it('does not send to a newly authorized endpoint if a primary request was already running', async () => {
    const router = createModelRouter()
    router.authorize(primary, backup)
    const createClient = vi.fn()
    const client = wrapModelClient({ completeAction: async () => {
      router.authorize(primary, { ...backup, model: 'other' })
      throw timedOut
    } }, { router, createClient })
    await expect(client.completeAction(primary)).rejects.toBe(timedOut)
    expect(createClient).not.toHaveBeenCalled()
  })

  it('revoking permission aborts an active fallback and drops its late result', async () => {
    const router = createModelRouter()
    router.authorize(primary, backup)
    const client = wrapModelClient({ completeAction: async () => { throw timedOut } }, { router, createClient: () => ({
      completeAction: async ({ signal }) => {
        router.clear()
        expect(signal?.aborted).toBe(true)
        return 'late'
      },
    }) })
    await expect(client.completeAction(primary)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects credential reuse across endpoints and redacts suspect model labels', () => {
    expect(fallbackProblem(primary, { ...backup, apiKey: primary.apiKey })).toBe('key')
    expect(fallbackProblem(primary, { ...backup, baseUrl: 'https://other.example/?key=abc' })).toBe('url')
    expect(fallbackProblem(primary, { ...backup, baseUrl: 'http://other.example' })).toBe('url')
    expect(modelLabel({ ...primary, model: 'sk-1234567890abcd123456' })).toBe('custom · …')
    expect(modelLabel({ ...primary, model: primary.apiKey })).toBe('custom · …')
  })
})
