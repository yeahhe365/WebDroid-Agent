import { assertValidBaseUrl } from './baseUrlValidation'
import {
  buildChatCompletionPayload,
  buildFinalResponsePayload,
  buildRepairActionRequest,
} from './openAiPayload'
import { OpenAiClientError } from './openAiErrors'
import {
  formatApiError,
  readJsonOrUndefined,
  readStreamingModelText,
} from './openAiResponse'
import { fetchWithRetry } from './httpRetry'
import { withModelRequestTimeout } from './modelRequestTimeout'
import { normalizeBaseUrl } from './openAiClient'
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
  isOpenAiOfficialReasoningEffort,
  type OpenAiOfficialReasoningEffort,
  type OpenAiReasoningMode,
  type OpenAiReasoningSummary,
} from './openAiTypes'
import {
  OPENAI_RESPONSES_PATH,
  type ResponsesCreateRequest,
  type ResponsesCreateResponse,
  type ResponsesInputContentPart,
  type ResponsesInputMessage,
  type ResponsesReasoningConfig,
} from './openAiResponsesTypes'

export const DEFAULT_OPENAI_RESPONSES_RETRY_DELAYS_MS = [500, 1000] as const

export type OpenAiResponsesClientOptions = {
  proxyUrl?: string
  /** Resolves the shared proxy token for the local Node proxy, when enabled. */
  proxyTokenProvider?: () => Promise<string | undefined>
  retryDelaysMs?: readonly number[]
  /** Overall request timeout; 0 disables it. Defaults to 180s. */
  timeoutMs?: number
}

export function createOpenAiResponsesClient(
  fetcher: typeof fetch = fetch,
  options: OpenAiResponsesClientOptions = {},
): OpenAiClient {
  async function postResponses(
    request: Pick<
      CompletionRequest,
      | 'baseUrl'
      | 'apiKey'
      | 'stream'
      | 'reasoningEffort'
      | 'openaiReasoningMode'
      | 'openaiReasoningSummary'
    > & ModelRequestControls,
    chatPayload: ChatCompletionPayload,
  ) {
    const proxyUrl = options.proxyUrl?.trim()
    assertValidBaseUrl(request.baseUrl)
    const url = proxyUrl || `${normalizeBaseUrl(request.baseUrl)}${OPENAI_RESPONSES_PATH}`
    const payload = convertChatPayloadToResponses(chatPayload, {
      reasoningMode: request.openaiReasoningMode,
      reasoningSummary: request.openaiReasoningSummary,
    })

    return withModelRequestTimeout(
      async (signal) => {
        const proxyToken = proxyUrl ? await options.proxyTokenProvider?.() : undefined
        const response = await fetchWithRetry(
          fetcher,
          url,
          {
            method: 'POST',
            headers: proxyUrl
              ? {
                  'Content-Type': 'application/json',
                  ...(proxyToken ? { 'x-proxy-token': proxyToken } : {}),
                }
              : {
                  Authorization: `Bearer ${request.apiKey}`,
                  'Content-Type': 'application/json',
                },
            signal,
            body: JSON.stringify(
              proxyUrl
                ? {
                    baseUrl: request.baseUrl,
                    apiKey: request.apiKey,
                    path: OPENAI_RESPONSES_PATH,
                    payload,
                  }
                : payload,
            ),
          },
          {
            retryDelaysMs: options.retryDelaysMs ?? DEFAULT_OPENAI_RESPONSES_RETRY_DELAYS_MS,
            signal,
            label: 'OpenAI Responses request',
            beforeSend: request.beforeSend,
            onAttempt: request.onAttempt,
            onUsage: request.onUsage,
          },
        )

        if (request.stream) {
          if (!response.ok) {
            const body = await readJsonOrUndefined(response, request.onUsage)
            throw new OpenAiClientError(formatApiError(response.status, body))
          }
          return readStreamingResponsesText(response, request.onUsage, signal)
        }

        const body = (await readJsonOrUndefined(response, request.onUsage)) as ResponsesCreateResponse | undefined

        if (!response.ok) {
          throw new OpenAiClientError(formatApiError(response.status, body))
        }

        return extractResponsesText(body)
      },
      {
        signal: request.signal,
        timeoutMs: options.timeoutMs,
        label: 'OpenAI Responses request',
      },
    )
  }

  function completeAction(request: CompletionRequest) {
    return postResponses(request, buildChatCompletionPayload(request))
  }

  return {
    completeAction,
    completeFinalResponse(request: FinalResponseRequest) {
      return postResponses(request, buildFinalResponsePayload(request))
    },
    repairAction(request: RepairActionRequest) {
      return completeAction(buildRepairActionRequest(request))
    },
  }
}

export function convertChatPayloadToResponses(
  payload: ChatCompletionPayload,
  options: {
    reasoningMode?: OpenAiReasoningMode
    reasoningSummary?: OpenAiReasoningSummary
  } = {},
): ResponsesCreateRequest {
  const instructionParts: string[] = []
  const input: ResponsesInputMessage[] = []

  for (const message of payload.messages) {
    if (message.role === 'system') {
      if (message.content.trim()) {
        instructionParts.push(message.content)
      }
      continue
    }
    input.push(toResponsesInputMessage(message))
  }

  const reasoning = buildResponsesReasoning({
    effort: payload.reasoning_effort,
    mode: options.reasoningMode,
    summary: options.reasoningSummary,
  })

  return {
    model: payload.model,
    input,
    ...(instructionParts.length > 0
      ? { instructions: instructionParts.join('\n\n') }
      : {}),
    temperature: payload.temperature,
    max_output_tokens: payload.max_tokens,
    ...(reasoning ? { reasoning } : {}),
    ...(payload.response_format?.type === 'json_object'
      ? { text: { format: { type: 'json_object' as const } } }
      : {}),
    ...(payload.stream ? { stream: true } : {}),
  }
}

function buildResponsesReasoning({
  effort,
  mode,
  summary,
}: {
  effort?: ChatCompletionPayload['reasoning_effort']
  mode?: OpenAiReasoningMode
  summary?: OpenAiReasoningSummary
}): ResponsesReasoningConfig | undefined {
  const reasoning: ResponsesReasoningConfig = {}

  const mappedEffort = mapToOpenAiOfficialEffort(effort)
  if (mappedEffort) {
    reasoning.effort = mappedEffort
  }
  if (mode === 'pro') {
    reasoning.mode = 'pro'
  }
  if (summary) {
    reasoning.summary = summary
  }

  return Object.keys(reasoning).length > 0 ? reasoning : undefined
}

/** Map generic reasoning efforts onto GPT-5.6 Responses API values. */
export function mapToOpenAiOfficialEffort(
  effort: ChatCompletionPayload['reasoning_effort'] | undefined,
): OpenAiOfficialReasoningEffort | undefined {
  if (!effort) {
    return undefined
  }
  if (effort === 'minimal') {
    return 'low'
  }
  if (isOpenAiOfficialReasoningEffort(effort)) {
    return effort
  }
  return undefined
}

function toResponsesInputMessage(message: ChatMessage): ResponsesInputMessage {
  if (message.role === 'assistant') {
    return {
      role: 'assistant',
      content: typeof message.content === 'string' ? message.content : userContentToText(message.content),
    }
  }

  return {
    role: 'user',
    content: toResponsesUserContent(message.content),
  }
}

function toResponsesUserContent(
  content: UserContent,
): string | ResponsesInputContentPart[] {
  if (typeof content === 'string') {
    return content
  }

  const parts: ResponsesInputContentPart[] = []
  for (const item of content) {
    if (item.type === 'text') {
      parts.push({ type: 'input_text', text: item.text })
      continue
    }
    parts.push({
      type: 'input_image',
      image_url: item.image_url.url,
      detail: 'auto',
    })
  }
  return parts
}

function userContentToText(content: UserContent) {
  if (typeof content === 'string') {
    return content
  }
  return content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n')
    .trim()
}

export function extractResponsesText(response: ResponsesCreateResponse | undefined): string {
  if (!response) {
    throw new OpenAiClientError('No assistant content returned by model.')
  }
  checkResponseStatus(response)

  const text = collectOutputText(response)
  if (!text) {
    throw new OpenAiClientError('No assistant content returned by model.')
  }
  return text
}

function checkResponseStatus(response: ResponsesCreateResponse) {
  if (response.error) throw new OpenAiClientError(response.error.message || 'Model request failed.')
  if (response.incomplete_details?.reason === 'max_output_tokens') {
    throw new OpenAiClientError('Model ran out of tokens before completing its response.')
  }
  if (response.incomplete_details || (response.status && response.status !== 'completed')) {
    throw new OpenAiClientError(`Model response was ${response.status || 'incomplete'}.`)
  }
}

function collectOutputText(response: ResponsesCreateResponse): string {
  if (typeof response.output_text === 'string' && response.output_text.trim()) {
    return response.output_text.trim()
  }

  if (!Array.isArray(response.output)) {
    return ''
  }

  const chunks: string[] = []
  for (const item of response.output) {
    if (!item || typeof item !== 'object') {
      continue
    }
    if (item.type !== 'message' || !Array.isArray(item.content)) {
      continue
    }
    for (const part of item.content) {
      if (
        part &&
        typeof part === 'object' &&
        (part.type === 'output_text' || part.type === 'text') &&
        typeof part.text === 'string'
      ) {
        chunks.push(part.text)
      }
    }
  }
  return chunks.join('').trim()
}

export function readStreamingResponsesText(
  response: Response,
  onUsage?: (usage: ModelTokenUsage) => void,
  signal?: AbortSignal,
): Promise<string> {
  type Event = { type?: string; delta?: unknown; response?: ResponsesCreateResponse }
  return readStreamingModelText<Event>(response, onUsage, (event) => {
    const result = event.response
    const terminal = event.type === 'response.completed'
    if (result && (terminal || (result.status !== 'in_progress' && result.status !== 'queued'))) {
      checkResponseStatus(result)
    }
    if (event.type === 'response.incomplete' || event.type === 'response.cancelled') {
      throw new OpenAiClientError('Model did not complete its response.')
    }
    if (terminal) return { terminal, fullText: result && (collectOutputText(result) || undefined) }
    // Reasoning and tool-call deltas are not user-visible assistant text.
    const visible = event.type === 'response.output_text.delta' || event.type === 'delta'
    return { text: visible && typeof event.delta === 'string' ? event.delta : '' }
  }, signal)
}
