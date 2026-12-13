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

function readStoredValue(storage: SettingsStorage, key: string): string | null {
  try {
    return storage.getItem(key)
  } catch {
    // Storage access can throw (Safari private mode, storage disabled, quota
    // errors). Treat it as "no stored value" so the app still boots.
    return null
  }
}

export function loadSettings(storage: SettingsStorage = localStorage): AppSettings {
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

/** Returns false when the browser refused the write (quota / disabled storage). */
export function saveSettings(
  settings: AppSettings,
  storage: SettingsStorage = localStorage,
): boolean {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)))
    return true
  } catch {
    return false
  }
}

function loadLegacySettings(storage: SettingsStorage): AppSettings {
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

/**
 * Keys that only an exported settings file (or a hand-written equivalent) carries.
 * Used to tell "this is not a settings file" apart from "this settings file omits
 * a field", because normalizeSettings fills every gap from DEFAULT_SETTINGS and
 * would otherwise silently reset the whole app when the wrong file is picked.
 */
const SETTINGS_SIGNATURE_KEYS = [
  'actionProtocol',
  'modelConfig',
  'maxSteps',
  'themeMode',
  'languageMode',
  'safetyStrictness',
  'disabledActionTools',
  'confirmSensitiveActions',
  'unrestrictedMode',
  'memoryEnabled',
  'streamResponses',
  'actionSettleMs',
] as const

function looksLikeSettingsRecord(value: Record<string, unknown>): boolean {
  return SETTINGS_SIGNATURE_KEYS.some((key) => key in value)
}

/**
 * Parses an imported settings file. Returns null when the payload is not a
 * settings file at all, so the caller can report an invalid file instead of
 * applying a full set of defaults over the user's current configuration.
 */
export function parseSettingsFile(value: unknown): AppSettings | null {
  if (!isRecord(value)) {
    return null
  }

  if (value.type === 'webdroid-agent-settings') {
    return isRecord(value.data) ? normalizeSettings(value.data) : null
  }

  return looksLikeSettingsRecord(value) ? normalizeSettings(value) : null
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
 * confirmation, relax strictness, or blank the API key held here.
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
  if (!isRecord(parsed) || !looksLikeSettingsRecord(parsed)) {
    return null
  }

  return mergeImportedSettings(current, normalizeSettings(parsed))
}

export function parseSettingsImport(value: unknown): AppSettings {
  if (!isRecord(value)) {
    return DEFAULT_SETTINGS
  }

  if (value.type === 'webdroid-agent-settings' && isRecord(value.data)) {
    return normalizeSettings(value.data)
  }

  return normalizeSettings(value)
}

/**
 * Settings written to disk must never carry credentials: the API key is
 * stripped from the exported payload. Importing such a file keeps whatever key
 * is configured locally (see `mergeImportedSettings`).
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
 * - an empty imported API key never clears the key configured locally;
 * - an import can never enable `unrestrictedMode`;
 * - an import can never turn `confirmSensitiveActions` off;
 * - an import can never relax `safetyStrictness` below the local setting.
 */
export function mergeImportedSettings(
  current: AppSettings,
  imported: AppSettings,
): AppSettings {
  return {
    ...imported,
    modelConfig: {
      ...imported.modelConfig,
      apiKey: imported.modelConfig.apiKey || current.modelConfig.apiKey,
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
  return typeof value === 'string' && value.trim() ? value : fallback
}

function readNumber(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function normalizeMaxSteps(value: unknown, fallback = DEFAULT_SETTINGS.maxSteps) {
  return Math.min(Math.max(readNumber(value, fallback), MIN_AGENT_STEPS), MAX_AGENT_STEPS)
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
