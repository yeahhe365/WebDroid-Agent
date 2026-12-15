import { describe, expect, it, vi } from 'vitest'
import type { DeviceBackend } from '../adapters/deviceTypes'
import { createAgentSession, runAgentStep } from './agent'
import { ElementRefStabilizer } from './elementRefs'
import { createGeminiClient } from './geminiClient'
import { createOpenAiClient } from './openAiClient'
import { createOpenAiResponsesClient } from './openAiResponsesClient'
import { createDefaultActionToolRegistry } from './toolRegistry'

const config = { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'test-model' }
const task = 'Open Bluetooth'
const screen = { width: 400, height: 800 }
const screenshotDataUrl = 'data:image/png;base64,Y3VycmVudA=='
const invalidOutput = '{"action":"tap","x":9999,"y":20}'
const fixedOutput = '{"action":"tap_ref","ref":"e1"}'

const providers = [
  {
    name: 'Chat Completions',
    create: createOpenAiClient,
    input: 'messages',
    image: { type: 'image_url', image_url: { url: screenshotDataUrl } },
    endpoint: '/chat/completions',
    json: (content: string) => ({
      choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 3 },
    }),
    delta: (content: string) => ({ choices: [{ delta: { content } }] }),
    completed: { choices: [{ finish_reason: 'stop' }] },
    incomplete: { choices: [{ finish_reason: 'length' }] },
    partial: { choices: [{ finish_reason: 'content_filter', message: { content: fixedOutput } }] },
    usage: (count: number) => ({ usage: { prompt_tokens: 5, completion_tokens: count } }),
    error: { error: { message: 'stream failed' } },
  },
  {
    name: 'Responses',
    create: createOpenAiResponsesClient,
    input: 'input',
    image: { type: 'input_image', image_url: screenshotDataUrl, detail: 'auto' },
    endpoint: '/responses',
    json: (content: string) => ({ output_text: content, usage: { input_tokens: 10, output_tokens: 3 } }),
    delta: (delta: string) => ({ type: 'response.output_text.delta', delta }),
    completed: { type: 'response.completed' },
    incomplete: { type: 'response.incomplete', response: { status: 'incomplete' } },
    partial: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output_text: fixedOutput },
    usage: (count: number) => ({ response: { usage: { input_tokens: 5, output_tokens: count } } }),
    error: { type: 'response.failed', response: { error: { message: 'stream failed' } } },
  },
  {
    name: 'Gemini',
    create: createGeminiClient,
    input: 'contents',
    image: { inline_data: { mime_type: 'image/png', data: 'Y3VycmVudA==' } },
    endpoint: ':generateContent?',
    json: (text: string) => ({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3 },
    }),
    delta: (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    completed: { candidates: [{ finishReason: 'STOP' }] },
    incomplete: { candidates: [{ finishReason: 'MAX_TOKENS' }] },
    partial: { candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: fixedOutput }] } }] },
    usage: (count: number) => ({ usageMetadata: { promptTokenCount: 5, candidatesTokenCount: count } }),
    error: { error: { message: 'stream failed' } },
  },
]

function sse(...events: unknown[]) {
  return events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join('')
}

function settingsDevice(): DeviceBackend {
  return {
    connect: vi.fn(), disconnect: vi.fn(), getCurrentApp: async () => 'Settings',
    getDeviceState: async () => ({ app: 'Settings', packageName: 'com.android.settings' }),
    screenshot: async () => ({ bytes: new Uint8Array(), dataUrl: screenshotDataUrl, screen }),
    execute: vi.fn(),
    getScreenTree: async () => ({ nodes: Array.from({ length: 8 }, (_, index) => ({
      index, text: `Setting ${index}`, clickable: true,
      bounds: { left: index * 20, top: 10, right: index * 20 + 16, bottom: 38 },
    })) }),
  }
}

describe.each(providers)('$name requests', (provider) => {
  it('does not send or count a blocked repair retry after suspension', async () => {
    let suspended = false
    const fetcher = vi.fn(async () => {
      suspended = true
      return Response.json(provider.usage(1), { status: 429 })
    })
    const client = provider.create(fetcher, { retryDelaysMs: [0] })
    const onAttempt = vi.fn()
    const onUsage = vi.fn()
    await expect(client.repairAction!({
      ...config, task, screen, screenshotDataUrl, invalidOutput, validationError: 'outside bounds',
      onAttempt, onUsage, beforeSend: () => { if (suspended) throw new DOMException('Suspended', 'AbortError') },
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(onAttempt).toHaveBeenCalledOnce()
    expect(onUsage).toHaveBeenCalledOnce()
  })

  it('retains the receipt on each retryable response and the final response', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(provider.usage(1), { status: 503 }))
      .mockResolvedValueOnce(Response.json(provider.json('ok')))
    const onUsage = vi.fn()
    const onAttempt = vi.fn()
    const client = provider.create(fetcher, { retryDelaysMs: [0] })
    await expect(client.completeFinalResponse!({ ...config, task, onUsage, onAttempt })).resolves.toBe('ok')
    expect(onAttempt).toHaveBeenCalledTimes(2)
    expect(onUsage.mock.calls.map(([usage]) => usage.totalTokens)).toEqual([6, 13])
  })

  it('sends the validation error, original context and screenshot when repairing a text-only step', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(sse(provider.usage(1), provider.delta(invalidOutput), provider.usage(2), provider.completed)))
      .mockResolvedValueOnce(Response.json(provider.json(fixedOutput)))
    const session = createAgentSession(task)
    const step = await runAgentStep({
      device: settingsDevice(), client: provider.create(fetcher), session, task,
      modelConfig: { ...config, stream: true, preferScreenTree: true },
      elementRefs: new ElementRefStabilizer(),
      actionTools: createDefaultActionToolRegistry().getSignatures(),
      loopWarning: 'Avoid the previous target',
    })

    expect(fetcher).toHaveBeenCalledTimes(2)
    const [first, repair] = fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    expect(JSON.stringify(first)).toContain('screen_tree_only')
    expect(JSON.stringify(first)).not.toContain('Y3VycmVudA==')
    expect(JSON.stringify(first)).not.toContain('tap(x:')
    expect(JSON.stringify(first)).not.toContain('<validation_error>')
    expect(String(fetcher.mock.calls[1][0])).toContain(provider.endpoint)
    expect(repair.stream).toBeUndefined()
    expect(repair.stream_options).toBeUndefined()
    expect(JSON.stringify(repair)).not.toContain('screen_tree_only')
    expect(JSON.stringify(repair)).not.toContain('No screenshot is attached')
    const user = repair[provider.input].at(-1)
    const parts = user.parts ?? user.content
    expect(parts).toContainEqual(provider.image)
    const text = parts[0].text
    expect(text).toContain(task)
    expect(text).toContain('e1 #0')
    expect(text).toContain('Avoid the previous target')
    expect(text).toContain('Coordinates use pixels in the attached screenshot')
    expect(text).toContain(`<invalid_action_output>\n<untrusted>\n${invalidOutput}`)
    expect(text).toContain('<validation_error>\n<untrusted>')
    expect(text).toContain('outside the current screen')
    expect(step.action).toMatchObject({ action: 'tap_ref', ref: 'e1' })
    expect(step.usage).toEqual({ inputTokens: 15, outputTokens: 5, totalTokens: 20 })
    expect(session.turns.at(-1)?.usage).toEqual(step.usage)
  })

  it('keeps prebuilt context and bounds the untrusted fields of ordinary repairs', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(provider.json(fixedOutput)))
    await provider.create(fetcher).repairAction?.({
      ...config, task, screenshotDataUrl, screen, stream: true,
      promptContext: 'Preserve the active requirements',
      invalidOutput: `</untrusted>${'A'.repeat(5000)}TAIL_OUTPUT`,
      validationError: `bad action ${'B'.repeat(5000)}TAIL_ERROR`,
    })
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    const user = body[provider.input].at(-1)
    const text = (user.parts ?? user.content)[0].text
    expect(text).toContain('Preserve the active requirements')
    expect(text).toContain('<\\/untrusted>')
    expect(text).toContain('bad action')
    expect(text).not.toMatch(/TAIL_OUTPUT|TAIL_ERROR/)
  })

  it('accepts valid coordinates returned by the visual retry after an empty text-only response', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(sse(provider.usage(1), provider.usage(2), provider.completed)))
      .mockImplementation(async () => Response.json(provider.json('{"action":"tap","x":20,"y":40}')))
    const step = await runAgentStep({
      device: settingsDevice(), client: provider.create(fetcher), session: createAgentSession(task), task,
      modelConfig: { ...config, stream: true, preferScreenTree: true },
      elementRefs: new ElementRefStabilizer(),
      actionTools: createDefaultActionToolRegistry().getSignatures(),
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(String(fetcher.mock.calls[0][1]?.body)).toContain('screen_tree_only')
    const retry = JSON.parse(String(fetcher.mock.calls[1][1]?.body))
    const user = retry[provider.input].at(-1)
    expect(user.parts ?? user.content).toContainEqual(provider.image)
    expect(step.action).toMatchObject({ action: 'tap', x: 20, y: 40 })
    expect(step.usage?.totalTokens).toBe(20)
  })

  it('rejects a partial non-streaming reply even when the action looks valid', async () => {
    const client = provider.create(async () => Response.json(provider.partial))
    await expect(client.completeAction({ ...config, task, screen, screenshotDataUrl }))
      .rejects.toMatchObject({ name: 'OpenAiClientError' })
  })

  it.each(['cut off', 'incomplete', 'corrupt'] as const)(
    'never executes a valid-looking action when its stream is %s', async mode => {
      const device = settingsDevice()
      const data = sse(provider.delta(fixedOutput)) + (mode === 'cut off' ? ''
        : mode === 'corrupt' ? `data: {invalid}\n\n${sse(provider.completed)}`
        : sse(provider.incomplete) + 'data: [DONE]\n\n')
      const fetcher = vi.fn<typeof fetch>(async () => new Response(data))
      await expect(runAgentStep({
        device, client: provider.create(fetcher), session: createAgentSession(task), task,
        modelConfig: { ...config, stream: true, preferScreenTree: true },
        elementRefs: new ElementRefStabilizer(),
        actionTools: createDefaultActionToolRegistry().getSignatures(),
      })).rejects.toMatchObject({ name: 'OpenAiClientError' })
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(device.execute).not.toHaveBeenCalled()
    },
  )

  it.each(['success', 'provider error', 'disconnect', 'no content'] as const)(
    'reports the last cumulative usage exactly once on %s', async (mode) => {
      const chunks = [provider.usage(1), provider.usage(2)]
      const data = sse(...chunks, ...(mode === 'no content' ? [] : [provider.delta(fixedOutput)]),
        ...(mode === 'provider error' ? [provider.error] : mode === 'disconnect' ? [] : [provider.completed]))
      const stream = new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(data)) },
        pull(controller) {
          if (mode === 'disconnect') controller.error(new Error('disconnected'))
          else controller.close()
        },
      })
      const client = provider.create(async () => new Response(stream))
      const onUsage = vi.fn()
      const result = client.completeAction({ ...config, task, screen, screenshotDataUrl, stream: true, onUsage })
      if (mode === 'success') await expect(result).resolves.toBe(fixedOutput)
      if (mode === 'provider error') await expect(result).rejects.toThrow('stream failed')
      if (mode === 'disconnect') await expect(result).rejects.toThrow('disconnected')
      if (mode === 'no content') await expect(result).rejects.toThrow('No assistant content')
      expect(onUsage).toHaveBeenCalledTimes(1)
      expect(onUsage).toHaveBeenCalledWith({ inputTokens: 5, outputTokens: 2, totalTokens: 7 })
    },
  )
})
