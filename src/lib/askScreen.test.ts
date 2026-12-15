import { describe, expect, it, vi } from 'vitest'
import { askScreen, cropScreen } from './askScreen'
import { createOpenAiClient } from './openAiClient'
import { createOpenAiResponsesClient } from './openAiResponsesClient'
import { createGeminiClient } from './geminiClient'

const model = { model: 'vision', apiKey: 'test', baseUrl: 'https://example.test/v1', history: [{step: 1, currentApp: 'PRIVATE'}], screenTree: {text: 'PRIVATE'}, conversation: [{ role: 'user', content: 'PRIVATE' }], recalledScreenshots: [{dataUrl: 'PRIVATE'}] }
const crop = { dataUrl: 'data:image/png;base64,Y3JvcA==', screen: { width: 12, height: 15 } }
const content = '{"action":"done","message":"蓝色"}'

describe('Read-only crop question', () => {
  it.each([
    ['chat', createOpenAiClient, { choices: [{ message: { content } }] }],
    ['responses', createOpenAiResponsesClient, { status: 'completed', output: [{ type: 'message', content: [{type: 'output_text', text: content}] }] }],
    ['gemini', createGeminiClient, { candidates: [{ finishReason: 'STOP', content: { parts: [{text: content}] } }] }],
  ] as const)('sends the read-only instructions, question and selected image through %s', async (provider, create, body) => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body)))
    const response = await askScreen(create(fetcher), model, crop, '颜色？', new AbortController().signal, true)
    expect(response).toBe('蓝色')
    expect(fetcher).toHaveBeenCalledTimes(1)
    const payload = String(fetcher.mock.calls[0][1]?.body)
    expect(payload).toContain('颜色？')
    expect(payload).toContain('Y3JvcA==')
    expect(payload).not.toContain('PRIVATE')
    const parsed = JSON.parse(payload)
    const system = provider === 'responses' ? parsed.instructions : provider === 'gemini'
      ? parsed.systemInstruction.parts[0].text : parsed.messages.find((m: {role: string}) => m.role === 'system')?.content
    expect(system).toContain('Read-only image question')
    expect(system).toContain('{"action":"done","message":"your answer"}')
    expect(system).not.toContain('颜色？')
    expect(payload).not.toMatch(/phone-control agent|choose exactly one next action|Supported canonical JSON actions/)
  })

  it.each([
    ['{"action":"done","summary":" blue "}', 'blue'],
    ['{"action":"done","message":"blue","summary":"Image reviewed"}', 'blue'],
    ['{"action":"done","message":"  ","summary":"blue"}', 'blue'],
    ['{"action":"done","message":" ","summary":5}', null],
    ['{"action":"tap","message":"blue","summary":"blue"}', null],
    ['{"action":"sequence","actions":[{"action":"done"}],"summary":"blue"}', null],
    ['{"summary":"blue"}', null],
    ['invalid', null],
  ])('requires done and accepts a nonempty answer from %s', async (output, expected) => {
    const client = { completeAction: vi.fn(async () => output) }
    await expect(askScreen(client, model, crop, 'Color?', new AbortController().signal, false)).resolves.toBe(expected)
    expect(client.completeAction).toHaveBeenCalledTimes(1)
  })

  it('refuses out-of-range, noninteger, tiny and full image crops', () => {
    const image = {naturalWidth: 50, naturalHeight: 100} as HTMLImageElement
    for (const [x, y, width, height] of [[0,0,50,100], [0,1,50,100], [49,1,2,3], [NaN,0,10,10], [1.4,0,25,25], [0,8,1,30], [-1,0,30,30]]) {
      expect(cropScreen(image, {x,y,width,height})).toBeNull()
    }
  })
})
