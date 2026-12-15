import {
  buildChatCompletionPayload,
  buildFinalResponsePayload,
  buildRepairActionRequest,
} from './openAiPayload'
import { OpenAiClientError } from './openAiErrors'
import {
  extractAssistantText,
  formatApiError,
  readJsonOrUndefined,
  readStreamingModelText,
} from './openAiResponse'
import { fetchWithRetry } from './httpRetry'
import { withModelRequestTimeout } from './modelRequestTimeout'
import type {
  ChatCompletionPayload,
  ChatMessage,
  CompletionRequest,
  FinalResponseRequest,
  ModelRequestControls,
  ModelTokenUsage,
  OpenAiClient,
  RepairActionRequest,
  UserContent,
} from './openAiTypes'
import {
  GEMINI_BASE_URL,
  toGeminiThinkingLevel,
  type GeminiContent,
  type GeminiGenerateContentRequest,
  type GeminiGenerateContentResponse,
  type GeminiPart,
} from './geminiTypes'

export const DEFAULT_GEMINI_RETRY_DELAYS_MS = [500, 1000] as const

export type GeminiClientOptions = {
  retryDelaysMs?: readonly number[]
  /** Overall request timeout; 0 disables it. Defaults to 180s. */
  timeoutMs?: number
}

export function createGeminiClient(
  fetcher: typeof fetch = fetch,
  options: GeminiClientOptions = {},
): OpenAiClient {
  async function postGemini(
    request: Pick<CompletionRequest, 'baseUrl' | 'apiKey' | 'model' | 'stream'> & ModelRequestControls,
    payload: ChatCompletionPayload,
  ) {
    const baseUrl = (request.baseUrl || GEMINI_BASE_URL).trim().replace(/\/+$/, '')
    const model = request.model.replace(/^models\//, '')
    const useStream = Boolean(request.stream)
    const action = useStream ? 'streamGenerateContent' : 'generateContent'
    const query = useStream ? '?alt=sse&' : '?'
    const url = `${baseUrl}/models/${model}:${action}${query}key=${encodeURIComponent(request.apiKey)}`
    const geminiPayload = convertChatPayloadToGemini(payload)

    return withModelRequestTimeout(
      async (signal) => {
        const response = await fetchWithRetry(
          fetcher,
          url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify(geminiPayload),
          },
          {
            retryDelaysMs: options.retryDelaysMs ?? DEFAULT_GEMINI_RETRY_DELAYS_MS,
            signal,
            label: 'Gemini request',
            beforeSend: request.beforeSend,
            onAttempt: request.onAttempt,
            onUsage: request.onUsage,
          },
        )

        if (useStream) {
          if (!response.ok) {
            const body = await readJsonOrUndefined(response, request.onUsage)
            throw new OpenAiClientError(formatApiError(response.status, body))
          }
          return readStreamingGeminiText(response, request.onUsage, signal)
        }

        const body = (await readJsonOrUndefined(response, request.onUsage)) as
          | GeminiGenerateContentResponse
          | undefined

        if (!response.ok) {
          throw new OpenAiClientError(formatApiError(response.status, body))
        }

        return extractGeminiText(body)
      },
      { signal: request.signal, timeoutMs: options.timeoutMs, label: 'Gemini request' },
    )
  }

  function completeAction(request: CompletionRequest) {
    return postGemini(request, buildChatCompletionPayload(request))
  }

  return {
    completeAction,
    completeFinalResponse(request: FinalResponseRequest) {
      return postGemini(request, buildFinalResponsePayload(request))
    },
    repairAction(request: RepairActionRequest) {
      return completeAction(buildRepairActionRequest(request))
    },
  }
}

export function convertChatPayloadToGemini(
  payload: ChatCompletionPayload,
): GeminiGenerateContentRequest {
  const systemParts: Array<{ text: string }> = []
  const contents: GeminiContent[] = []

  for (const message of payload.messages) {
    if (message.role === 'system') {
      systemParts.push({ text: message.content })
      continue
    }
    contents.push(toGeminiContent(message))
  }

  const thinkingLevel = toGeminiThinkingLevel(payload.reasoning_effort)
  const generationConfig: GeminiGenerateContentRequest['generationConfig'] = {
    temperature: payload.temperature,
    maxOutputTokens: payload.max_tokens,
    ...(payload.response_format ? { responseMimeType: 'application/json' as const } : {}),
    ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
  }

  return {
    contents,
    ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
  }
}

function toGeminiContent(message: ChatMessage): GeminiContent {
  const role: GeminiContent['role'] = message.role === 'assistant' ? 'model' : 'user'
  return { role, parts: toGeminiParts(message.content) }
}

function toGeminiParts(content: UserContent): GeminiPart[] {
  if (typeof content === 'string') {
    return [{ text: content }]
  }
  const parts: GeminiPart[] = []
  for (const item of content) {
    if (item.type === 'text') {
      parts.push({ text: item.text })
      continue
    }
    const parsed = parseDataUrl(item.image_url.url)
    if (parsed) {
      parts.push({ inline_data: { mime_type: parsed.mimeType, data: parsed.data } })
    }
  }
  return parts
}

function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const match = /^data:([^;]+);base64,(.*)$/.exec(url)
  if (!match) {
    return null
  }
  return { mimeType: match[1], data: match[2] }
}

function readCandidate(response: GeminiGenerateContentResponse) {
  const candidate = response.candidates?.[0]
  const reason = candidate?.finishReason
  if (reason && reason !== 'STOP' && reason !== 'FINISH_REASON_UNSPECIFIED') {
    throw new OpenAiClientError(`Gemini did not finish its answer (${reason}).`)
  }
  const text = candidate?.content?.parts
    ?.map(part => 'thought' in part && part.thought === true ? '' : part.text ?? '')
    .join('')
  return { text, complete: reason === 'STOP' }
}

function extractGeminiText(response: GeminiGenerateContentResponse | undefined): string {
  if (!response || response.error) {
    const message = response?.error?.message ?? 'No assistant content returned by model.'
    throw new OpenAiClientError(message)
  }
  const text = readCandidate(response).text?.trim()
  if (!text) {
    // Fall back to OpenAI shape in case a proxy/Gemini-OpenAI endpoint answered.
    return extractAssistantText(response)
  }
  return text
}

function readStreamingGeminiText(
  response: Response,
  onUsage?: (usage: ModelTokenUsage) => void,
  signal?: AbortSignal,
): Promise<string> {
  return readStreamingModelText(response, onUsage, readCandidate, signal)
}
