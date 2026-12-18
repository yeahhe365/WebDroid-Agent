import { OpenAiClientError } from './openAiErrors'
import { touchModelRequest } from './modelRequestTimeout'
import type { ModelTokenUsage } from './openAiTypes'

function checkChatFinish(reason: unknown) {
  if (reason == null || reason === '') return false
  if (typeof reason === 'string' && /^(stop|end_turn|eos_token|stop_sequence)$/i.test(reason)) return true
  throw new OpenAiClientError(`Model did not finish its answer (${String(reason)}).`)
}

export function extractAssistantText(response: unknown): string {
  if (isRecord(response) && response.error) {
    const message = isRecord(response.error) ? response.error.message : response.error
    throw new OpenAiClientError(typeof message === 'string' ? message : 'Model request failed.')
  }
  if (!isRecord(response) || !Array.isArray(response.choices)) {
    throw new OpenAiClientError('No assistant content returned by model.')
  }

  const choice = response.choices[0]
  checkChatFinish(choice?.finish_reason)
  const content = choice?.message?.content
  if (typeof content === 'string' && content.trim()) {
    return content.trim()
  }

  if (Array.isArray(content)) {
    const text = content
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim()
    if (text) {
      return text
    }
  }

  throw new OpenAiClientError('No assistant content returned by model.')
}

export function normalizeTokenUsage(raw: unknown, previous?: ModelTokenUsage): ModelTokenUsage | undefined {
  if (!isRecord(raw)) {
    return undefined
  }

  const input = readTokenCount(raw.input_tokens ?? raw.prompt_tokens ?? raw.promptTokenCount)
  const output = readTokenCount(
    raw.output_tokens ?? raw.completion_tokens ?? raw.candidatesTokenCount,
  )
  const reported = readTokenCount(raw.total_tokens ?? raw.totalTokenCount)
  if (reported === undefined && input === undefined && output === undefined) return
  // SSE readings are cumulative. Keep previously known fields if a trailing
  // packet omits them, but mark the resulting price as incomplete.
  const inputTokens = input ?? previous?.inputTokens ?? 0
  const outputTokens = output ?? previous?.outputTokens ?? 0
  const split = inputTokens + outputTokens
  const total = reported || split
  if (!total) {
    return undefined
  }

  return {
    inputTokens,
    outputTokens,
    totalTokens: total,
    ...((input === undefined || output === undefined || (reported ?? split) !== split) && { partial: true }),
  }
}

type UsageCallback = (usage: ModelTokenUsage) => void

export function reportedUsage(body: unknown, previous?: ModelTokenUsage) {
  if (!isRecord(body)) return undefined
  const response = isRecord(body.response) ? body.response : undefined
  return normalizeTokenUsage(response?.usage ?? body.usage ?? body.usageMetadata, previous)
}

function reportUsage(onUsage: UsageCallback | undefined, usage: ModelTokenUsage | undefined) {
  if (!usage || !onUsage) return
  try {
    onUsage(usage)
  } catch {
    // Instrumentation must not change the model request result.
  }
}

function readTokenCount(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined
}

export async function readJsonOrUndefined(response: Response, onUsage?: UsageCallback) {
  try {
    const body: unknown = await response.json()
    reportUsage(onUsage, reportedUsage(body))
    return body
  } catch {
    return undefined
  }
}

// A gateway may keep the connection open without sending [DONE]. Give the
// optional usage packet a single grace period after a successful finish.
const STREAM_USAGE_GRACE_MS = 250

/** Each provider streams cumulative usage. Report the last count once, even if reading fails. */
export async function readStreamingModelText<T>(
  response: Response,
  onUsage: UsageCallback | undefined,
  readChunk: (event: T) => { text?: string; complete?: boolean; terminal?: boolean; fullText?: string },
  signal?: AbortSignal,
): Promise<string> {
  if (!response.body) throw new OpenAiClientError('Model API returned an empty stream.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let usage: ModelTokenUsage | undefined
  let buffer = ''
  let eventName = ''
  let pendingData = ''
  let text = ''
  // Chat and Gemini may send a separate usage packet after the last token.
  let complete = false
  let terminal = false
  let finalUsage = false
  let usageTimer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => { void reader.cancel().catch(() => {}) }

  function parseLine(line: string) {
    if (!line) {
      if (pendingData) throw new OpenAiClientError('Model stream contained invalid JSON.')
      eventName = ''
      return
    }
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim()
      return
    }
    if (!line.startsWith('data:')) return
    const data = pendingData + line.slice(5).trim()
    if (!data || data === 'ping') return
    if (data === '[DONE]') {
      terminal = true
      return
    }
    let event: unknown
    try {
      event = JSON.parse(data)
    } catch {
      // SSE allows one JSON object to span multiple data fields. Gateways
      // also send complete objects on adjacent lines without a blank line.
      pendingData = data + '\n'
      return
    }
    pendingData = ''
    if (!isRecord(event)) throw new OpenAiClientError('Model stream contained an invalid event.')
    if (eventName && !event.type) event.type = eventName
    const count = reportedUsage(event, usage)
    usage = count ?? usage
    const nested = isRecord(event.response) ? event.response : undefined
    const error = nested?.error ?? event.error
    if (error || eventName === 'error' || event.type === 'error' || event.type === 'response.failed') {
      const message = isRecord(error) ? error.message : event.message
      throw new OpenAiClientError(typeof message === 'string' ? message : 'Model stream failed.')
    }
    const chunk = readChunk(event as T)
    if (chunk.text && complete) throw new OpenAiClientError('Model sent more text after completion.')
    text = chunk.fullText ?? (text + (chunk.text ?? ''))
    complete ||= Boolean(chunk.complete)
    // Counts before the finish may still be partial.
    finalUsage ||= complete && Boolean(count)
    terminal = Boolean(chunk.terminal)
  }

  try {
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cancel, { once: true })
    while (true) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (value) touchModelRequest(signal)
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        parseLine(line)
        if (terminal) break
      }
      if (terminal || finalUsage) {
        cancel()
        break
      }
      if (done) break
      if (complete && usageTimer === undefined) {
        usageTimer = setTimeout(() => {
          // Cancellation resolves a pending read with done=true. A partial
          // line left in the buffer at this point isn't a real EOF event.
          terminal = true
          cancel()
        }, STREAM_USAGE_GRACE_MS)
      }
    }
    if (!terminal && !finalUsage && buffer) parseLine(buffer)
    if (pendingData) throw new OpenAiClientError('Model stream contained invalid JSON.')
    if (!terminal && !complete) throw new OpenAiClientError('Model stream ended before completion.')
    if (!text.trim()) throw new OpenAiClientError('No assistant content returned by model.')
    return text.trim()
  } catch (error) {
    cancel()
    throw error
  } finally {
    clearTimeout(usageTimer)
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
    reportUsage(onUsage, usage)
  }
}

type ChatStreamEvent = {
  choices?: Array<{ finish_reason?: string; delta?: { content?: unknown }; message?: { content?: unknown } }>
}

export function readStreamingAssistantText(response: Response, onUsage?: UsageCallback, signal?: AbortSignal) {
  return readStreamingModelText<ChatStreamEvent>(response, onUsage, (event) => {
    const choice = event.choices?.[0]
    const content = choice?.delta?.content ?? choice?.message?.content
    return { text: typeof content === 'string' ? content : '', complete: checkChatFinish(choice?.finish_reason) }
  }, signal)
}

export function formatApiError(status: number, body: unknown) {
  if (isRecord(body)) {
    const error = body.error
    if (isRecord(error) && typeof error.message === 'string') {
      return `Model API failed with ${status}: ${error.message}`
    }
  }
  return `Model API failed with ${status}.`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
