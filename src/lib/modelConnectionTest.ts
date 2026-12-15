import { throwIfAborted, withAbort } from './abortSignal'
import { describeBaseUrlProblem } from './baseUrlValidation'
import { describeCspBlock, installCspViolationTracking, wasBlockedByCspAfterFailure } from './cspBlocked'
import { withModelRequestTimeout } from './modelRequestTimeout'
import { formatApiError, readJsonOrUndefined } from './openAiResponse'
import { normalizeBaseUrl } from './openAiClient'
import { isOpenAiProvider } from './modelProviders'
import { isGeminiProvider } from './geminiTypes'
import type { ModelConfig } from './openAiTypes'

export type ModelConnectionTestResult = {
  message: string
  ok: boolean
}

export type ModelConnectionTestOptions = {
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>
  modelConfig: ModelConfig
  proxyToken?: string
  proxyUrl?: string
  signal?: AbortSignal
  timeoutMs?: number
}

const DEFAULT_TEST_TIMEOUT_MS = 30_000

/** Probe the same generation endpoint and proxy path as a real request. */
export async function testModelConnection({
  fetcher = fetch,
  modelConfig,
  proxyToken,
  proxyUrl,
  signal,
  timeoutMs = DEFAULT_TEST_TIMEOUT_MS,
}: ModelConnectionTestOptions): Promise<ModelConnectionTestResult> {
  const baseUrl = modelConfig.baseUrl.trim()
  const apiKey = modelConfig.apiKey.trim()
  const model = modelConfig.model.trim()

  if (!baseUrl || !apiKey || !model) {
    return { ok: false, message: 'Base URL, API key and model are required.' }
  }
  const baseUrlProblem = describeBaseUrlProblem(baseUrl)
  if (baseUrlProblem) {
    return { ok: false, message: baseUrlProblem }
  }

  installCspViolationTracking()
  const useGemini = isGeminiProvider(modelConfig.provider)
  const useResponses = isOpenAiProvider(modelConfig.provider)
  const proxy = useGemini ? undefined : proxyUrl?.trim()
  const normalizedBase = normalizeBaseUrl(baseUrl)
  const path = useResponses ? '/responses' : '/chat/completions'
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  let url: string
  let body: string
  if (useGemini) {
    const modelName = model.replace(/^models\//, '')
    url = `${normalizedBase}/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`
    body = JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      generationConfig: { maxOutputTokens: 1 },
    })
  } else {
    const payload = useResponses
      // The Responses API rejects max_output_tokens below 16.
      ? { model, input: 'ping', max_output_tokens: 16 }
      : { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false }
    url = proxy || `${normalizedBase}${path}`
    if (proxy) {
      if (proxyToken) headers['x-proxy-token'] = proxyToken
    } else {
      headers.Authorization = `Bearer ${apiKey}`
    }
    body = JSON.stringify(proxy ? { baseUrl, apiKey, path, payload } : payload)
  }

  try {
    const { response, data } = await withModelRequestTimeout(
      async (requestSignal) => {
        throwIfAborted(requestSignal)
        const request = fetcher(url, { method: 'POST', headers, body, signal: requestSignal })
        const response = await withAbort(request, requestSignal)
        // Keep the timeout active if the server sends headers and then stalls.
        const data: unknown = await withAbort(readJsonOrUndefined(response), requestSignal)
        return { response, data }
      },
      { label: 'Model connection test', signal, timeoutMs },
    )
    if (!response.ok) {
      return { ok: false, message: formatApiError(response.status, data) }
    }
    // A small token budget can legitimately yield an empty result array.
    // Validate the protocol envelope without requiring a complete reply.
    const field = useGemini ? 'candidates' : useResponses ? 'output' : 'choices'
    if (data && typeof data === 'object') {
      const result = data as Record<string, unknown>
      if (result.error || result.status === 'failed' || result.status === 'cancelled') {
        const error = result.error
        const message = error && typeof error === 'object' && 'message' in error ? error.message : error
        return { ok: false, message: typeof message === 'string' ? message : 'Model request failed.' }
      }
      if (Array.isArray(result[field]) || (useResponses && typeof result.output_text === 'string')) {
        return { ok: true, message: model }
      }
    }
    return { ok: false, message: 'Unexpected model response. Check the Base URL and provider.' }
  } catch (caught) {
    const endpoint = proxy || baseUrl
    if (caught instanceof TypeError && await wasBlockedByCspAfterFailure(endpoint)) {
      return { ok: false, message: describeCspBlock(endpoint) }
    }
    return {
      ok: false,
      message: caught instanceof Error ? caught.message : String(caught),
    }
  }
}
