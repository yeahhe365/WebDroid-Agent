import { afterEach, describe, expect, it, vi } from 'vitest'
import { createModelRouter, wrapModelClient } from './modelRouter'
import { createOpenAiClient } from './openAiClient'
import { extractAssistantText, normalizeTokenUsage, readStreamingAssistantText } from './openAiResponse'

describe('extractAssistantText', () => {
  it('reads assistant content from a chat completion response', () => {
    expect(
      extractAssistantText({
        choices: [{ message: { content: '{"action":"done"}' } }],
      }),
    ).toBe('{"action":"done"}')
  })

  it('rejects empty completion responses', () => {
    expect(() => extractAssistantText({ choices: [] })).toThrow('No assistant content')
  })

  it('rejects error envelopes even when they contain text', () => {
    expect(() => extractAssistantText({
      error: { message: 'generation failed' }, choices: [{ message: { content: 'stale' } }],
    })).toThrow('generation failed')
  })
})

describe('readStreamingAssistantText', () => {
  const stop = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n'
  const usage = (tokens: number) => `data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":${tokens}}}\n\n`

  afterEach(() => { vi.useRealTimers() })

  it('keeps the primary reply when a gateway sends final usage but never closes or sends DONE', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(stop))
        controller.enqueue(new TextEncoder().encode(usage(2)))
      }, cancel,
    })
    const primary = { apiKey: 'test', baseUrl: 'https://primary.example/v1', model: 'primary' }
    const router = createModelRouter()
    expect(router.authorize(primary, { ...primary, model: 'backup' })).toBe(true)
    const createClient = vi.fn(() => ({ completeAction: async () => 'backup result' }))
    const client = wrapModelClient(createOpenAiClient(async () => new Response(stream), { timeoutMs: 60 }), {
      router, createClient,
    })
    const onUsage = vi.fn()
    const result = client.completeAction({
      ...primary, stream: true, task: 'Check battery', onUsage,
      screen: { width: 100, height: 200 }, screenshotDataUrl: 'data:image/png;base64,abc',
    })
    await vi.advanceTimersByTimeAsync(60)
    await expect(result).resolves.toBe('ok')
    expect(createClient).not.toHaveBeenCalled()
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({ inputTokens: 5, outputTokens: 2, totalTokens: 7 })
    expect(cancel).toHaveBeenCalledOnce()
    expect(stream.locked).toBe(false)
  })

  it('uses a delayed final usage packet even when earlier chunks already reported usage', async () => {
    vi.useFakeTimers()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(usage(1) + stop))
        setTimeout(() => controller.enqueue(new TextEncoder().encode(usage(2) + 'data: [DO')), 20)
      },
    })
    const onUsage = vi.fn()
    const result = readStreamingAssistantText(new Response(stream), onUsage)
    await vi.advanceTimersByTimeAsync(20)
    expect(stream.locked).toBe(false)
    await expect(result).resolves.toBe('ok')
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({ inputTokens: 5, outputTokens: 2, totalTokens: 7 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps known input and output when the last cumulative packet reports only the total', async () => {
    const onUsage = vi.fn()
    const body = usage(1) + stop + 'data: {"usage":{"total_tokens":11}}\n\n'
    await expect(readStreamingAssistantText(new Response(body), onUsage)).resolves.toBe('ok')
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({ inputTokens: 5, outputTokens: 1, totalTokens: 11, partial: true })
  })

  it('does not parse a partial usage line as a complete event when its own grace period expires', async () => {
    vi.useFakeTimers()
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(stop + 'data: {"usage":')) },
    })
    const onUsage = vi.fn()
    const result = expect(readStreamingAssistantText(new Response(stream), onUsage)).resolves.toBe('ok')
    await vi.advanceTimersByTimeAsync(250)
    await result
    expect(onUsage).not.toHaveBeenCalled()
    expect(stream.locked).toBe(false)
  })

  it('bounds the wait for optional usage even if heartbeats keep arriving', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(stop))
        setTimeout(() => controller.enqueue(new TextEncoder().encode(': ping\n\n')), 200)
      }, cancel,
    })
    const result = readStreamingAssistantText(new Response(stream))
    await vi.advanceTimersByTimeAsync(250)
    expect(cancel).toHaveBeenCalledOnce()
    await expect(result).resolves.toBe('ok')
    expect(stream.locked).toBe(false)
  })

  it('accepts EOF after stop immediately and clears the usage timer', async () => {
    vi.useFakeTimers()
    await expect(readStreamingAssistantText(new Response(stop))).resolves.toBe('ok')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('honours a user abort while waiting for trailing usage', async () => {
    vi.useFakeTimers()
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(stop)) } })
    const controller = new AbortController()
    const result = readStreamingAssistantText(new Response(stream), undefined, controller.signal)
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reads a multiline event across UTF-8 packet boundaries and ignores heartbeats', async () => {
    const bytes = new TextEncoder().encode([
      ': heartbeat', '', 'data: {"choices":[',
      'data: {"delta":{"content":"完成"},"finish_reason":"stop"}]}', '', '',
    ].join('\r\n'))
    const stream = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    })
    await expect(readStreamingAssistantText(new Response(stream))).resolves.toBe('完成')
  })

  it('rejects an error even when its type is only present in the SSE event name', async () => {
    const response = new Response([
      'data: {"choices":[{"delta":{"content":"partial"}}]}', '',
      'event: error', 'data: {"message":"response failed"}', '', 'data: [DONE]', '', '',
    ].join('\n'))
    await expect(readStreamingAssistantText(response)).rejects.toThrow('response failed')
  })

  it('cancels a stalled reader and releases the body when the user stops', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream({ cancel })
    const controller = new AbortController()
    const result = readStreamingAssistantText(new Response(stream), undefined, controller.signal)
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancel).toHaveBeenCalledOnce()
    expect(stream.locked).toBe(false)
  })

  it('stops the reader at the DONE sentinel even when a gateway keeps the stream open', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start(controller) {
        const delta = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'
        controller.enqueue(new TextEncoder().encode(`${delta}data: [DONE]\n\n${delta}`))
      }, cancel,
    })
    const result = readStreamingAssistantText(new Response(stream))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(cancel).toHaveBeenCalledTimes(1)
    await expect(result).resolves.toBe('ok')
  })
})


describe('normalizeTokenUsage', () => {
  it('distinguishes explicit zero output from a missing split or a mismatched total', () => {
    expect(normalizeTokenUsage({ prompt_tokens: 50 })).toEqual({ inputTokens: 50, outputTokens: 0, totalTokens: 50, partial: true })
    expect(normalizeTokenUsage({ prompt_tokens: 50, completion_tokens: 0 })).toEqual({ inputTokens: 50, outputTokens: 0, totalTokens: 50 })
    expect(normalizeTokenUsage({ total_tokens: 90 })).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 90, partial: true })
    expect(normalizeTokenUsage({ promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 9 })).toMatchObject({ totalTokens: 9, partial: true })
  })

  it('reads OpenAI chat usage', () => {
    expect(
      normalizeTokenUsage({ prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 }),
    ).toEqual({ inputTokens: 120, outputTokens: 30, totalTokens: 150 })
  })

  it('reads Responses and Gemini usage shapes', () => {
    expect(normalizeTokenUsage({ input_tokens: 10, output_tokens: 5 })).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    })
    expect(
      normalizeTokenUsage({ promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 }),
    ).toEqual({ inputTokens: 7, outputTokens: 3, totalTokens: 10 })
  })

  it('ignores missing and zero usage', () => {
    expect(normalizeTokenUsage(undefined)).toBeUndefined()
    expect(normalizeTokenUsage({ total_tokens: 0 })).toBeUndefined()
  })
})
