import type { ScreenSize } from './actionTypes'
import type { ModelConfig, OpenAiClient } from './openAiTypes'
import type { ModelScreenshotView } from './screenshot'

export type Region = ScreenSize & { x: number; y: number }
type Point = { clientX: number; clientY: number }

/** Endpoints in displayed pixels, returned as an integer crop of the decoded image. */
export function screenRegion(a: Point, b: Point, rect: DOMRect, size: ScreenSize): Region {
  function axis(start: number, end: number, offset: number, length: number, pixels: number) {
    const clamp = (v: number) => Math.max(0, Math.min(pixels, Math.round((v - offset) * pixels / length)))
    const p = clamp(start)
    const q = clamp(end)
    return [Math.min(p, q), Math.abs(p - q)]
  }
  const [x, width] = axis(a.clientX, b.clientX, rect.left, rect.width, size.width)
  const [y, height] = axis(a.clientY, b.clientY, rect.top, rect.height, size.height)
  return { x, y, width, height }
}

export function cropScreen(image: HTMLImageElement, region: Region): ModelScreenshotView | null {
  const { x, y, width, height } = region
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 2 || height < 2 ||
    x + width > image.naturalWidth || y + height > image.naturalHeight ||
    (width === image.naturalWidth && height === image.naturalHeight)) return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No canvas')
  ctx.drawImage(image, x, y, width, height, 0, 0, width, height)
  const dataUrl = canvas.toDataURL('image/png')
  if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('Crop unavailable')
  return { dataUrl, screen: { width, height } }
}

/** Standalone visual Q&A. No session, device, tool dispatch or repair loop. */
export async function askScreen(client: OpenAiClient, model: ModelConfig, crop: ModelScreenshotView,
  question: string, signal: AbortSignal, zh: boolean) {
  signal.throwIfAborted()
  const task = question.trim()
  if (!task) throw new Error('Question required')
  const output = await client.completeAction({
    baseUrl: model.baseUrl, apiKey: model.apiKey, provider: model.provider, model: model.model,
    reasoningEffort: model.reasoningEffort, openaiReasoningMode: model.openaiReasoningMode,
    openaiReasoningSummary: model.openaiReasoningSummary, qwenThinkingEnabled: model.qwenThinkingEnabled,
    qwenThinkingBudget: model.qwenThinkingBudget, stream: false, signal, task,
    screenshotDataUrl: crop.dataUrl, screen: crop.screen, treeOnly: false, readOnlyImageQuestion: true,
    promptContext: [
      `Answer in ${zh ? 'Simplified Chinese' : 'English'}.`,
      `Question: ${JSON.stringify(task)}`,
    ].join('\n'),
  })
  signal.throwIfAborted()
  let response
  try { response = JSON.parse(output) } catch { return null }
  if (response?.action !== 'done') return null
  for (const text of [response.message, response.summary]) {
    if (typeof text === 'string' && text.trim()) return text.trim()
  }
  return null
}
