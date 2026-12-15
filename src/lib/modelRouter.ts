import { throwIfAborted } from './abortSignal'
import { isValidBaseUrl } from './baseUrlValidation'
import { OpenAiClientError } from './openAiErrors'
import type { CompletionRequest, FinalResponseRequest, ModelConfig, ModelTokenUsage, OpenAiClient, RepairActionRequest } from './openAiTypes'
import { sensitiveCategory } from './sensitiveFilter'
import { recordUsage } from './usageStats'

type Request = CompletionRequest | RepairActionRequest | FinalResponseRequest
type Grant = { primary: ModelConfig; fallback: ModelConfig; controller: AbortController }
export type ModelRouter = ReturnType<typeof createModelRouter>

function endpoint(base: string) {
  return base.trim().replace(/\/+$/, '')
}

function identity({ apiKey, baseUrl, model, provider }: ModelConfig): ModelConfig {
  return { apiKey, baseUrl, model, provider }
}

function samePrimary(a: ModelConfig, b: ModelConfig) {
  return a.apiKey === b.apiKey && a.model === b.model && a.provider === b.provider && endpoint(a.baseUrl) === endpoint(b.baseUrl)
}

// Only a provider preset and bounded model identifier enter the usage ledger.
export function modelLabel({ model, apiKey, provider }: ModelConfig) {
  const printable = /^[\p{L}\p{N}._+@:/-]{1,128}$/u.test(model) && !model.includes('://') &&
    !sensitiveCategory(model) && !(apiKey.length > 3 && model.includes(apiKey))
  return `${provider ?? 'custom'} · ${printable ? model : '…'}`
}

export function fallbackProblem(primary: ModelConfig, fallback: ModelConfig) {
  if (!primary.apiKey || !primary.model || !isValidBaseUrl(primary.baseUrl)) return 'primary'
  if (!fallback.apiKey.trim() || !fallback.model.trim() || !isValidBaseUrl(fallback.baseUrl)) return 'missing'
  const url = new URL(fallback.baseUrl)
  if (url.username || url.password || url.search || url.hash ||
    (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return 'url'
  if (endpoint(primary.baseUrl) !== endpoint(fallback.baseUrl) && (primary.apiKey.trim() === fallback.apiKey.trim() ||
    (primary.apiKey.length > 3 && fallback.baseUrl.includes(primary.apiKey)))) return 'key'
  if (samePrimary(primary, fallback)) return 'duplicate'
  if (modelLabel(fallback).endsWith('…') || (primary.apiKey.length > 3 && fallback.model.includes(primary.apiKey))) return 'model'
  return null
}

// The grant belongs to one running App, never to localStorage, other tabs or
// an imported config. Revoke both a pending handoff and an in-flight fallback.
export function createModelRouter() {
  let grant: Grant | undefined
  function clear() {
    const old = grant
    grant = undefined
    old?.controller.abort()
  }
  return {
    clear,
    bind(primary: ModelConfig) {
      if (grant && !samePrimary(grant.primary, primary)) clear()
    },
    current(primary: ModelConfig) {
      return grant && samePrimary(grant.primary, primary) ? grant : undefined
    },
    authorize(primary: ModelConfig, fallback: ModelConfig) {
      if (fallbackProblem(primary, fallback)) return false
      clear()
      grant = { primary: identity(primary), fallback: identity(fallback), controller: new AbortController() }
      return true
    },
  }
}

// Match the clients' transport errors only. A truncated stream, malformed
// output, CSP block or authentication failure must not trigger another send.
function transient(caught: unknown) {
  return caught instanceof OpenAiClientError &&
    /^(?:Model API failed with (?:408|429|5\d\d)\b|(?:OpenAI(?: Responses)?|Gemini) request timed out after \d+ms\.)/.test(caught.message)
}

async function measured<T extends Request>(request: T, send: (input: T) => Promise<string>) {
  throwIfAborted(request.signal)
  let sum: ModelTokenUsage | undefined
  let settled = false
  let attempts = 0
  let complete = 0
  let reported = false
  const onAttempt = () => {
    attempts++
    reported = false
    request.onAttempt?.()
  }
  const onUsage = (usage: ModelTokenUsage) => {
    if (settled || reported) return
    reported = true
    if (!usage.partial && usage.inputTokens + usage.outputTokens === usage.totalTokens) complete++
    sum = {
      inputTokens: (sum?.inputTokens ?? 0) + usage.inputTokens,
      outputTokens: (sum?.outputTokens ?? 0) + usage.outputTokens,
      totalTokens: (sum?.totalTokens ?? 0) + usage.totalTokens,
    }
    request.onUsage?.(usage)
  }
  try {
    const result = await send({ ...request, onAttempt, onUsage })
    throwIfAborted(request.signal)
    return result
  } finally {
    settled = true
    const requests = attempts || (sum ? 1 : 0)
    // A workflow cancelled during proxy setup never reached the provider.
    if (requests || !request.signal?.aborted) {
      void recordUsage(modelLabel(request), sum, new Date(), { requests, incomplete: requests - complete })
    }
  }
}

type Options = {
  router: ModelRouter
  createClient: (provider: ModelConfig['provider']) => OpenAiClient
  onFallback?: (model: string) => void
}

export function wrapModelClient(primary: OpenAiClient, { router, createClient, onFallback }: Options): OpenAiClient {
  async function route<T extends Request>(request: T, send: (client: OpenAiClient, input: T) => Promise<string>) {
    const grant = router.current(request)
    try {
      return await measured(request, (input) => send(primary, input))
    } catch (error) {
      throwIfAborted(request.signal)
      if (!grant || grant !== router.current(request) || !transient(error)) throw error
      request.beforeSend?.()
      const { controller, fallback } = grant
      const signal = request.signal ? AbortSignal.any([request.signal, controller.signal]) : controller.signal
      const next = {
        ...request,
        baseUrl: fallback.baseUrl, model: fallback.model, apiKey: fallback.apiKey, provider: fallback.provider,
        reasoningEffort: undefined, openaiReasoningMode: undefined, openaiReasoningSummary: undefined,
        qwenThinkingEnabled: undefined, qwenThinkingBudget: undefined, signal,
      }
      const backup = createClient(fallback.provider)
      onFallback?.(modelLabel(fallback))
      return measured(next, (input) => send(backup, input))
    }
  }
  return {
    completeAction: (request) => route(request, (client, input) => client.completeAction(input)),
    ...(primary.completeFinalResponse && {
      completeFinalResponse: (request) => route(request, (client, input) => client.completeFinalResponse!(input)),
    }),
    ...(primary.repairAction && { repairAction: (request) => route(request, (client, input) => client.repairAction!(input)) }),
  }
}
