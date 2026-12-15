import {
  isOpenAiReasoningMode,
  isOpenAiReasoningSummary,
  isReasoningEffort,
  type ModelConfig,
} from './openAiTypes'
import {
  DEFAULT_ACTION_PROTOCOL,
  isActionProtocol,
  type ActionProtocol,
} from './actionProtocol'
import { isActionToolName, type ActionToolName } from './toolRegistry'
import {
  DEFAULT_QWEN_THINKING_BUDGET,
  MAX_QWEN_THINKING_BUDGET,
  MIN_QWEN_THINKING_BUDGET,
  isModelProviderPreset,
  migrateProvider,
} from './modelProviders'
import {
  DEFAULT_SAFETY_STRICTNESS,
  isSafetyStrictness,
  type SafetyStrictness,
} from './actionRisk'
import type { ExportEnvelope } from './fileExport'

export type ThemeMode = 'system' | 'light' | 'dark'
export type LanguageMode = 'system' | 'zh-CN' | 'en-US'

export type AppSettings = {
  actionProtocol: ActionProtocol
  modelConfig: ModelConfig
  maxSteps: number
  memoryEnabled: boolean
  taskNotificationsEnabled: boolean
  preferAdbKeyboard: boolean
  confirmSensitiveActions: boolean
  unrestrictedMode: boolean
  safetyStrictness: SafetyStrictness
  screenBlackoutDuringAutoControl: boolean
  streamResponses: boolean
  disabledActionTools: ActionToolName[]
  actionSettleMs: number
  doubleTapIntervalMs: number
  keyboardStepMs: number
  themeMode: ThemeMode
  languageMode: LanguageMode
}

export type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>

export const MIN_AGENT_STEPS = 1
export const MAX_AGENT_STEPS = 500

const SETTINGS_KEY = 'webdroid-agent-settings'
// Keep the previous project keys so existing browser settings survive the rename to WebDroid Agent.
const LEGACY_PROJECT_SETTINGS_KEY = 'webadb-autoglm-settings'
const LEGACY_SETTINGS_KEY = 'webadb-demo-settings'
const LEGACY_BASE_URL_KEY = 'webadb-demo-base-url'
const LEGACY_MODEL_KEY = 'webadb-demo-model'

export const DEFAULT_SETTINGS: AppSettings = {
  actionProtocol: DEFAULT_ACTION_PROTOCOL,
  modelConfig: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-5.5',
  },
  maxSteps: 150,
  memoryEnabled: false,
  taskNotificationsEnabled: false,
  preferAdbKeyboard: false,
  confirmSensitiveActions: true,
  unrestrictedMode: false,
  safetyStrictness: DEFAULT_SAFETY_STRICTNESS,
  screenBlackoutDuringAutoControl: false,
  streamResponses: false,
  disabledActionTools: [],
  actionSettleMs: 1000,
  doubleTapIntervalMs: 100,
  keyboardStepMs: 1000,
  themeMode: 'system',
  languageMode: 'system',
}

function readStoredValue(storage: SettingsStorage | undefined, key: string): string | null {
  try {
    return (storage ?? globalThis.localStorage).getItem(key)
  } catch {
    // Storage access can throw (Safari private mode, storage disabled, quota
    // errors). Treat it as "no stored value" so the app still boots.
    return null
  }
}

export function loadSettings(storage?: SettingsStorage): AppSettings {
  const raw =
    readStoredValue(storage, SETTINGS_KEY) ??
    readStoredValue(storage, LEGACY_PROJECT_SETTINGS_KEY) ??
    readStoredValue(storage, LEGACY_SETTINGS_KEY)
  if (raw) {
    try {
      return normalizeSettings(JSON.parse(raw))
    } catch {
      return loadLegacySettings(storage)
    }
  }

  return loadLegacySettings(storage)
}

// A write can land before its storage event reaches this tab. Keep changes from
// both snapshots, preferring the latest edit when both changed the same field.
export function mergeConcurrentSettings(
  previous: AppSettings,
  latest: AppSettings,
  other: AppSettings,
): AppSettings {
  const merged = { ...latest }
  function keepOtherIfUnchanged<Key extends keyof AppSettings>(key: Key) {
    if (key === 'modelConfig') return
    if (JSON.stringify(previous[key]) === JSON.stringify(latest[key])) {
      merged[key] = other[key]
    }
  }
  SETTINGS_KEYS.forEach(keepOtherIfUnchanged)
  // Screen capture is a device preference. The model and its endpoint-specific
  // options stay together even when a different tab toggled this preference.
  const { preferScreenTree: previousTree, ...previousModel } = previous.modelConfig
  const { preferScreenTree: latestTree, ...latestModel } = latest.modelConfig
  const model = JSON.stringify(previousModel) === JSON.stringify(latestModel)
    ? other.modelConfig
    : latestModel
  merged.modelConfig = {
    ...model,
    preferScreenTree: previousTree === latestTree ? other.modelConfig.preferScreenTree : latestTree,
  }
  return normalizeSettings(merged)
}

/** Returns false when existing settings cannot be read or the write is refused. */
export function saveSettings(
  settings: AppSettings,
  storage?: SettingsStorage,
  previous?: AppSettings,
  onMerged?: (next: AppSettings) => void,
): boolean {
  let target: SettingsStorage
  let stored: string | null
  try {
    target = storage ?? globalThis.localStorage
    stored = target.getItem(SETTINGS_KEY)
  } catch {
    // Only a successful read returning null means it is safe to create a new record.
    return false
  }
  const local = normalizeSettings(settings)
  const localValue = JSON.stringify(local)
  if (stored === localValue) return true

  let next = local
  if (previous && onMerged && stored && stored !== JSON.stringify(previous)) {
    const remote = readSettingsFromStorageEvent({ key: SETTINGS_KEY, newValue: stored }, local)
    if (remote) next = mergeConcurrentSettings(previous, local, remote)
  }
  const serialized = next === local ? localValue : JSON.stringify(next)
  if (stored !== serialized) {
    try {
      target.setItem(SETTINGS_KEY, serialized)
    } catch {
      return false
    }
  }
  if (serialized !== localValue) {
    onMerged?.(next)
  }
  return true
}

function loadLegacySettings(storage?: SettingsStorage): AppSettings {
  return normalizeSettings({
    ...DEFAULT_SETTINGS,
    modelConfig: {
      ...DEFAULT_SETTINGS.modelConfig,
      baseUrl: readStoredValue(storage, LEGACY_BASE_URL_KEY) || DEFAULT_SETTINGS.modelConfig.baseUrl,
      model: readStoredValue(storage, LEGACY_MODEL_KEY) || DEFAULT_SETTINGS.modelConfig.model,
    },
  })
}

export type SettingsExportEnvelope = ExportEnvelope<AppSettings>

const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]

function looksLikeSettingsRecord(value: Record<string, unknown>): boolean {
  const keys = SETTINGS_KEYS.filter((key) => Object.hasOwn(value, key))
  if (keys.length === 0) return false
  return keys.every((key) => {
    const field = value[key]
    if (key === 'modelConfig') {
      if (!isRecord(field)) return false
      const modelKeys = Object.keys(DEFAULT_SETTINGS.modelConfig)
      const hasTreePreference = Object.hasOwn(field, 'preferScreenTree')
      if (hasTreePreference && typeof field.preferScreenTree !== 'boolean') return false
      return (hasTreePreference || modelKeys.some((name) => Object.hasOwn(field, name))) &&
        modelKeys.every((name) => !Object.hasOwn(field, name) || typeof field[name] === 'string')
    }
    if (key === 'disabledActionTools') return Array.isArray(field)
    if (key === 'themeMode') return readThemeMode(field, 'system') === field
    if (key === 'languageMode') return readLanguageMode(field, 'system') === field
    if (key === 'actionProtocol') return isActionProtocol(field)
    if (key === 'safetyStrictness') return isSafetyStrictness(field)
    return typeof field === typeof DEFAULT_SETTINGS[key]
  })
}

/** Partial imports retain the current preferences. A complete model snapshot
 * replaces the old provider and any provider-specific optional fields. */
export function parseSettingsFile(
  value: unknown,
  current: AppSettings = DEFAULT_SETTINGS,
): AppSettings | null {
  if (!isRecord(value) || (value.type !== undefined && value.type !== SETTINGS_KEY)) {
    return null
  }
  const data = value.type === SETTINGS_KEY ? value.data : value
  if (!isRecord(data) || !looksLikeSettingsRecord(data)) {
    return null
  }
  const model = data.modelConfig
  const modelConfig =
    isRecord(model) && !('baseUrl' in model && 'model' in model)
      ? { ...current.modelConfig, apiKey: '', ...model }
      : model ?? current.modelConfig
  return normalizeSettings({ ...current, ...data, modelConfig })
}

/**
 * Settings that another tab just wrote, ready to apply here, or null when the
 * storage event is not about our settings key or carries nothing usable.
 *
 * Two tabs used to overwrite each other: this tab saves its whole in-memory state
 * on every change, so a tab that merely held an older copy would silently revert a
 * setting changed in the other one (reproduced: theme set in tab A, maxSteps edited
 * in tab B, theme back to "system"). Applying the other tab's write first avoids it.
 *
 * It goes through mergeImportedSettings, so it can only tighten security: a write
 * from another tab can never switch on unrestricted mode, turn off sensitive-action
 * confirmation, or relax strictness. Explicit key removals must synchronize too.
 */
export function readSettingsFromStorageEvent(
  event: { key: string | null; newValue: string | null },
  current: AppSettings,
): AppSettings | null {
  if (event.key !== SETTINGS_KEY || !event.newValue) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(event.newValue)
  } catch {
    return null
  }
  const imported = parseSettingsFile(parsed, current)
  if (!imported) return null
  const merged = mergeImportedSettings(current, imported)
  // Exports omit credentials. In local storage an empty key means the user
  // actually removed it, and writing the old key back would undo that removal.
  if (isRecord(parsed) && isRecord(parsed.modelConfig) && parsed.modelConfig.apiKey === '') {
    merged.modelConfig.apiKey = ''
  }
  return merged
}

export function parseSettingsImport(value: unknown): AppSettings {
  return parseSettingsFile(value) ?? DEFAULT_SETTINGS
}

/**
 * Settings written to disk must never carry credentials: the API key is
 * stripped from the exported payload. Imports may reuse a local key only for
 * the same endpoint (see `mergeImportedSettings`).
 */
export function createSettingsExportData(settings: AppSettings): AppSettings {
  return {
    ...settings,
    modelConfig: {
      ...settings.modelConfig,
      apiKey: '',
    },
  }
}

/**
 * Merge an imported settings object over the current one without weakening the
 * local security posture:
 * - an imported endpoint cannot inherit a different endpoint’s API key;
 * - an import can never enable `unrestrictedMode`;
 * - an import can never turn `confirmSensitiveActions` off;
 * - an import can never relax `safetyStrictness` below the local setting.
 */
export function mergeImportedSettings(
  current: AppSettings,
  imported: AppSettings,
): AppSettings {
  const endpoint = (url: string) => url.trim().replace(/\/+$/, '')
  const sameEndpoint =
    endpoint(imported.modelConfig.baseUrl) === endpoint(current.modelConfig.baseUrl)
  return {
    ...imported,
    modelConfig: {
      ...imported.modelConfig,
      apiKey: imported.modelConfig.apiKey || (sameEndpoint ? current.modelConfig.apiKey : ''),
    },
    unrestrictedMode: imported.unrestrictedMode && current.unrestrictedMode,
    confirmSensitiveActions: imported.confirmSensitiveActions || current.confirmSensitiveActions,
    safetyStrictness: stricterStrictness(current.safetyStrictness, imported.safetyStrictness),
  }
}

const STRICTNESS_ORDER: Record<SafetyStrictness, number> = {
  relaxed: 0,
  balanced: 1,
  strict: 2,
}

function stricterStrictness(left: SafetyStrictness, right: SafetyStrictness): SafetyStrictness {
  return STRICTNESS_ORDER[left] >= STRICTNESS_ORDER[right] ? left : right
}

export function normalizeSettings(candidate: unknown): AppSettings {
  if (!isRecord(candidate)) {
    return DEFAULT_SETTINGS
  }

  const modelConfig = isRecord(candidate.modelConfig) ? candidate.modelConfig : {}
  const rawProvider = migrateProvider(modelConfig.provider)

  return {
    actionProtocol: readActionProtocol(candidate.actionProtocol, DEFAULT_SETTINGS.actionProtocol),
    modelConfig: {
      baseUrl: readString(modelConfig.baseUrl, DEFAULT_SETTINGS.modelConfig.baseUrl),
      apiKey: readString(modelConfig.apiKey, DEFAULT_SETTINGS.modelConfig.apiKey),
      model: readString(modelConfig.model, DEFAULT_SETTINGS.modelConfig.model),
      ...(typeof modelConfig.preferScreenTree === 'boolean'
        ? { preferScreenTree: modelConfig.preferScreenTree }
        : {}),
      ...(isModelProviderPreset(rawProvider) ? { provider: rawProvider } : {}),
      ...(isReasoningEffort(modelConfig.reasoningEffort)
        ? { reasoningEffort: modelConfig.reasoningEffort }
        : {}),
      ...(isModelProviderPreset(rawProvider) && rawProvider === 'openai'
        ? {
            ...(isOpenAiReasoningMode(modelConfig.openaiReasoningMode)
              ? { openaiReasoningMode: modelConfig.openaiReasoningMode }
              : {}),
            ...(isOpenAiReasoningSummary(modelConfig.openaiReasoningSummary)
              ? { openaiReasoningSummary: modelConfig.openaiReasoningSummary }
              : {}),
          }
        : {}),
      ...(isModelProviderPreset(rawProvider) && rawProvider === 'qwen'
        ? {
            qwenThinkingEnabled: readBoolean(modelConfig.qwenThinkingEnabled, true),
            qwenThinkingBudget: readRangeNumber(
              modelConfig.qwenThinkingBudget,
              DEFAULT_QWEN_THINKING_BUDGET,
              MIN_QWEN_THINKING_BUDGET,
              MAX_QWEN_THINKING_BUDGET,
            ),
          }
        : {}),
    },
    maxSteps: normalizeMaxSteps(candidate.maxSteps),
    memoryEnabled: readBoolean(candidate.memoryEnabled, DEFAULT_SETTINGS.memoryEnabled),
    taskNotificationsEnabled: readBoolean(
      candidate.taskNotificationsEnabled,
      DEFAULT_SETTINGS.taskNotificationsEnabled,
    ),
    preferAdbKeyboard: readBoolean(candidate.preferAdbKeyboard, DEFAULT_SETTINGS.preferAdbKeyboard),
    confirmSensitiveActions: readBoolean(
      candidate.confirmSensitiveActions,
      DEFAULT_SETTINGS.confirmSensitiveActions,
    ),
    unrestrictedMode: readBoolean(candidate.unrestrictedMode, DEFAULT_SETTINGS.unrestrictedMode),
    safetyStrictness: isSafetyStrictness(candidate.safetyStrictness)
      ? candidate.safetyStrictness
      : DEFAULT_SETTINGS.safetyStrictness,
    screenBlackoutDuringAutoControl: readBoolean(
      candidate.screenBlackoutDuringAutoControl,
      DEFAULT_SETTINGS.screenBlackoutDuringAutoControl,
    ),
    streamResponses: readBoolean(candidate.streamResponses, DEFAULT_SETTINGS.streamResponses),
    disabledActionTools: readActionToolNames(candidate.disabledActionTools),
    actionSettleMs: readRangeNumber(candidate.actionSettleMs, DEFAULT_SETTINGS.actionSettleMs, 100, 5000),
    doubleTapIntervalMs: readRangeNumber(
      candidate.doubleTapIntervalMs,
      DEFAULT_SETTINGS.doubleTapIntervalMs,
      20,
      1000,
    ),
    keyboardStepMs: readRangeNumber(candidate.keyboardStepMs, DEFAULT_SETTINGS.keyboardStepMs, 100, 5000),
    themeMode: readThemeMode(candidate.themeMode, DEFAULT_SETTINGS.themeMode),
    languageMode: readLanguageMode(candidate.languageMode, DEFAULT_SETTINGS.languageMode),
  }
}

function readString(value: unknown, fallback: string) {
  return typeof value === 'string' ? value : fallback
}

function readNumber(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function normalizeMaxSteps(value: unknown, fallback = DEFAULT_SETTINGS.maxSteps) {
  const steps = Math.round(readNumber(value, fallback))
  return Math.min(Math.max(steps, MIN_AGENT_STEPS), MAX_AGENT_STEPS)
}

function readRangeNumber(value: unknown, fallback: number, min: number, max: number) {
  const number = readNumber(value, fallback)
  return number >= min && number <= max ? number : fallback
}

function readBoolean(value: unknown, fallback: boolean) {
  return typeof value === 'boolean' ? value : fallback
}

function readThemeMode(value: unknown, fallback: ThemeMode): ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark' ? value : fallback
}

function readLanguageMode(value: unknown, fallback: LanguageMode): LanguageMode {
  return value === 'system' || value === 'zh-CN' || value === 'en-US' ? value : fallback
}

function readActionProtocol(value: unknown, fallback: ActionProtocol): ActionProtocol {
  return isActionProtocol(value) ? value : fallback
}

function readActionToolNames(value: unknown): ActionToolName[] {
  if (!Array.isArray(value)) {
    return DEFAULT_SETTINGS.disabledActionTools
  }

  return [...new Set(value.filter(isActionToolName))]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
