import { AlertTriangle, MessageSquare, Smartphone, X } from 'lucide-react'
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { LazyWebAdbDeviceBackend } from './adapters/lazyWebAdbBackend'
import type { AgentStep } from './lib/agent'
import type { ChatSubmissionMode } from './lib/chatInteraction'
import type { ChatReceipt } from './hooks/useAgentRunController'
import type { AgentAction } from './lib/actionTypes'
import type { ActionProtocol } from './lib/actionProtocol'
import { createOpenAiClient, type ModelClientNotice } from './lib/openAiClient'
import { createOpenAiResponsesClient } from './lib/openAiResponsesClient'
import { createGeminiClient } from './lib/geminiClient'
import { isGeminiProvider } from './lib/geminiTypes'
import { inferProviderPreset, isOpenAiProvider } from './lib/modelProviders'
import { isValidBaseUrl } from './lib/baseUrlValidation'
import type { ModelConfig } from './lib/openAiTypes'
import { OPENAI_PROXY_TOKEN_URL, OPENAI_PROXY_URL } from './lib/openAiRuntimeConfig'
import { fetchProxyToken } from './lib/proxyToken'
import { APP_COPY, resolveLocale } from './lib/appCopy'
import { localizedErrorMessage } from './lib/deviceErrors'
import {
  createSettingsExportData,
  loadSettings,
  mergeImportedSettings,
  normalizeMaxSteps,
  parseSettingsFile,
  type AppSettings,
} from './lib/settings'
import { createDefaultActionToolRegistry, type ActionToolName } from './lib/toolRegistry'
import { MEMORY_KEY, isSensitiveMemory, loadMemoryItems, addAutomaticMemory, saveMemoryItems } from './lib/memory'
import { sensitiveCategory } from './lib/sensitiveFilter'
import { downloadJsonFile, pickAndReadJsonFile } from './lib/fileExport'
import { buildTrajectoryArtifact } from './lib/trajectory'
import { parseChatHistoryImport } from './lib/agentThread'
import { groupChatItems } from './lib/chatRun'
import { getThreadRun } from './lib/taskRuns'
import {
  requestTaskNotificationPermission,
  showTaskNotification,
} from './lib/taskNotifications'
import type { StudioPage } from './components/Studio'
import type { VoiceDraft } from './components/VoicePanel'
import { useRoutes } from './hooks/useRoutes'
import { useAutomations } from './hooks/useAutomations'
import { createModelRouter, wrapModelClient } from './lib/modelRouter'
import { useAgentRunController } from './hooks/useAgentRunController'
import { useConfigTargetScroll } from './hooks/useConfigTargetScroll'
import { useDeviceController } from './hooks/useDeviceController'
import { useAgentSessionHistory } from './hooks/useAgentSessionHistory'
import { useBodyOverflow } from './hooks/useBodyOverflow'
import { useHotkeys } from './hooks/useHotkeys'
import { useDialogFocusTrap } from './hooks/useDialogFocusTrap'
import { useOverlayLayer } from './hooks/useOverlayLayer'
import { useSplitPane, WORKSPACE_SPLIT_STORAGE_KEY } from './hooks/useSplitPane'
import { useBusyTask } from './hooks/useBusyTask'
import { useBusyTaskDocumentTitle } from './hooks/useBusyTaskDocumentTitle'
import { useDocumentPreferences } from './hooks/useDocumentPreferences'
import { useLatestValue } from './hooks/useLatestValue'
import { useLocalResourcesState } from './hooks/useLocalResourcesState'
import { useOpenOverlayCount } from './hooks/useOpenOverlayCount'
import { usePersistedSettings } from './hooks/usePersistedSettings'
import { useRepositoryStats } from './hooks/useRepositoryStats'
import { useRunLog } from './hooks/useRunLog'
import { useStorageEstimate } from './hooks/useStorageEstimate'
import { AppProvider } from './components/AppContext'
import { AppTopbar } from './components/AppTopbar'
import { isWebUsbSupported } from './adapters/webUsbSupport'
import { createChatDrafts, focusChatComposer } from './lib/chatComposer'
import { DeviceQuickControls } from './components/DeviceQuickControls'
import { PhoneStage } from './components/PhoneStage'
import { ConversationPanel } from './components/ConversationPanel'
import { SetupHome } from './components/SetupHome'
import type { SensitiveActionDialogRequest } from './components/SensitiveActionDialog'
import { useToasts } from './hooks/useToasts'
import { appendAuditEntry } from './lib/auditLog'
import { buildActionPreview } from './lib/actionPreview'
import { testModelConnection } from './lib/modelConnectionTest'
import { formatCurrentAppLabel } from './components/deviceDisplay'
import { UNKNOWN_APP_NAME } from './lib/deviceState'
import { lazyWithRetry } from './lib/lazyWithRetry'

function createModelClient(
  provider: ModelConfig['provider'],
  onNotice?: (notice: ModelClientNotice) => void,
) {
  const proxyTokenUrl = OPENAI_PROXY_URL ? OPENAI_PROXY_TOKEN_URL : undefined
  const proxyTokenProvider = proxyTokenUrl
    ? () => fetchProxyToken(proxyTokenUrl)
    : undefined

  if (isGeminiProvider(provider)) {
    return createGeminiClient(globalThis.fetch)
  }
  if (isOpenAiProvider(provider)) {
    return createOpenAiResponsesClient(globalThis.fetch, {
      proxyUrl: OPENAI_PROXY_URL,
      proxyTokenProvider,
    })
  }
  return createOpenAiClient(globalThis.fetch, {
    proxyUrl: OPENAI_PROXY_URL,
    proxyTokenProvider,
    onNotice,
  })
}

const Studio = lazyWithRetry(() => import('./components/Studio').then(({ Studio }) => ({ default: Studio })))
const createBackend = () => new LazyWebAdbDeviceBackend()

const SettingsDialog = lazyWithRetry(() =>
  import('./components/SettingsDialog').then((module) => ({ default: module.SettingsDialog })),
)
const ConfigSidebar = lazyWithRetry(() =>
  import('./components/ConfigSidebar').then((module) => ({ default: module.ConfigSidebar })),
)
const TutorialPanel = lazyWithRetry(() =>
  import('./components/TutorialPanel').then((module) => ({ default: module.TutorialPanel })),
)
const RunLog = lazyWithRetry(() =>
  import('./components/RunLog').then((module) => ({ default: module.RunLog })),
)
const SensitiveActionDialog = lazyWithRetry(() =>
  import('./components/SensitiveActionDialog').then((module) => ({
    default: module.SensitiveActionDialog,
  })),
)
const UnrestrictedModeConfirmDialog = lazyWithRetry(() =>
  import('./components/UnrestrictedModeConfirmDialog').then((module) => ({
    default: module.UnrestrictedModeConfirmDialog,
  })),
)
const ConfirmDialog = lazyWithRetry(() =>
  import('./components/ConfirmDialog').then((module) => ({ default: module.ConfirmDialog })),
)
const ToastViewport = lazyWithRetry(() =>
  import('./components/ToastViewport').then((module) => ({ default: module.ToastViewport })),
)

function App() {
  const settings = useMemo(() => loadSettings(), [])
  const [backend] = useState(createBackend)
  const [studio, setStudio] = useState<StudioPage | null>(null)
  const closeStudio = () => setStudio(null)
  const routes = useRoutes()
  const [modelRouter] = useState(createModelRouter)
  const [modelConfig, setModelConfig] = useState<ModelConfig>(settings.modelConfig)
  // Keep the editable text intact while sending the same normalized values as Test connection.
  const runtimeModel = useMemo(() => ({
    ...modelConfig,
    provider: modelConfig.provider ?? inferProviderPreset(modelConfig.baseUrl, modelConfig.model),
    baseUrl: modelConfig.baseUrl.trim(),
    apiKey: modelConfig.apiKey.trim(),
    model: modelConfig.model.trim(),
  }), [modelConfig])
  const [actionProtocol, setActionProtocol] = useState<ActionProtocol>(settings.actionProtocol)
  const [disabledActionTools, setDisabledActionTools] = useState<ActionToolName[]>(
    settings.disabledActionTools,
  )
  const actionToolRegistry = useMemo(
    () => createDefaultActionToolRegistry(disabledActionTools),
    [disabledActionTools],
  )
  const [languageMode, setLanguageMode] = useState(settings.languageMode)
  const activeLocale = useMemo(() => resolveLocale(languageMode), [languageMode])
  const copy = APP_COPY[activeLocale]
  const zh = activeLocale === 'zh-CN'
  useEffect(() => { modelRouter.bind(runtimeModel) }, [modelRouter, runtimeModel])
  useEffect(() => () => modelRouter.clear(), [modelRouter])
  const [chatDrafts] = useState(createChatDrafts)
  const [voiceDrafts] = useState(() => new Map<string, VoiceDraft>())
  const appContextValue = useMemo(
    () => ({ copy, locale: activeLocale, chatDrafts }),
    [activeLocale, copy, chatDrafts],
  )
  const {
    appCards,
    appCardsJson,
    appCardsJsonError,
    customTools,
    customToolsJson,
    customToolsJsonError,
    resetAppCards,
    secretRecords,
    secretRecordsJson,
    secretRecordsJsonError,
    updateAppCardsJson,
    updateCustomToolsJson,
    updateSecretRecordsJson,
  } = useLocalResourcesState(copy)
  const [historySidebarOpen, setHistorySidebarOpen] = useState(false)
  const [maxSteps, setMaxSteps] = useState(settings.maxSteps)
  const [memoryEnabled, setMemoryEnabled] = useState(settings.memoryEnabled)
  const [memoryItems, setMemoryItems] = useState(() => loadMemoryItems())
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === null || event.key === MEMORY_KEY) setMemoryItems(loadMemoryItems())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  const [screenBlackoutDuringAutoControl, setScreenBlackoutDuringAutoControl] = useState(
    settings.screenBlackoutDuringAutoControl,
  )
  const [streamResponses, setStreamResponses] = useState(settings.streamResponses)
  const [taskNotificationsEnabled, setTaskNotificationsEnabled] = useState(
    settings.taskNotificationsEnabled,
  )
  const [themeMode, setThemeMode] = useState(settings.themeMode)
  const [configSidebarOpen, setConfigSidebarOpen] = useState(false)
  const {
    containerRef: workspaceSplitRef,
    handleProps: workspaceSplitHandleProps,
    isCustom: workspaceSplitIsCustom,
    splitPercent: workspaceSplitPercent,
  } = useSplitPane({
    ariaLabel: copy.resizePanes,
    defaultSplit: 52,
    storageKey: WORKSPACE_SPLIT_STORAGE_KEY,
  })
  const openConfigTarget = useConfigTargetScroll(configSidebarOpen, setConfigSidebarOpen)
  type WorkspaceTab = 'phone' | 'chat'
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('chat')
  const [setupDismissed, setSetupDismissed] = useState(() => {
    try {
      return globalThis.localStorage?.getItem('webdroid-setup-dismissed') === '1'
    } catch {
      return false
    }
  })
  const dismissSetup = useCallback(() => {
    setSetupDismissed(true)
    // Setup can be taller than a phone-sized viewport; entering the workspace
    // should not inherit the setup page's scroll offset.
    try {
      // Setting the scroll roots works in browsers and stays a no-op in jsdom.
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
    } catch {
      // Ignore document access failures in non-browser runtimes.
    }
    try {
      globalThis.localStorage?.setItem('webdroid-setup-dismissed', '1')
    } catch {
      // Ignore quota / private-mode failures; in-memory flag still applies.
    }
  }, [])
  const [pendingStep, setPendingStep] = useState<AgentStep | null>(null)
  const { logs, addLog, clearLogs } = useRunLog()
  // Built here rather than next to the model state so a degraded request can
  // reach the run log. The memo only tracks the provider: baseUrl, key and model
  // are read per request.
  const client = useMemo(
    () =>
      wrapModelClient(createModelClient(runtimeModel.provider, (notice: ModelClientNotice) => {
        addLog({ tone: 'warn', title: copy.streamUsageUnavailable, detail: notice.message })
      }), {
        router: modelRouter, createClient: createModelClient,
        onFallback: model => addLog({tone: 'warn', title: zh ? '已切换备用模型' : 'Switched to fallback model', detail: model}),
      }),
    [runtimeModel.provider, addLog, copy.streamUsageUnavailable, modelRouter, zh],
  )
  const { dismissToast, pushToast, toasts } = useToasts()
  useEffect(() => {
    const status = routes.status
    if (!status || status === 'recorded' || status === 'stopped' || status === 'done') return
    const title = {
      recovered: zh ? '已找回上次示范的草稿，请核对后保存。' : 'Recovered your demonstration. Review and save it.',
      unsupported: zh ? '示范已停止，敏感或无法识别的操作未录入。' : 'Recording stopped. A sensitive or unsupported action was omitted.',
      changed: zh ? '页面或控件无法核对，路线已停止。' : 'Route stopped. The screen or control could not be verified.',
      device: zh ? '路线已停止，请重新选择原手机。' : 'Route stopped. Select the original phone again.',
      limit: zh ? '示范已达到 40 步，请保存路线。' : 'Recording reached 40 steps. Save your route.',
      review: zh ? '操作可能已生效，路线已停止，请核对手机。' : 'Route stopped. Check the phone before repeating the action.',
    }[status]
    pushToast({ tone: 'warn', title, detail: zh ? '工具中心 → 示范与回放' : 'Tools → Teach & repeat' })
  }, [routes.status, zh, pushToast])
  // Device failures are raised outside React and carry an English message; the
  // code they carry is what makes the banner and the log readable.
  const formatTaskError = useCallback(
    (caught: unknown) => localizedErrorMessage(caught, copy),
    [copy],
  )
  const { busyTask, error, runTask, setError } = useBusyTask(({ label, message }) => {
    // Keep task failures in the persistent banner; toasts are for short-lived
    // confirmations from explicit user actions.
    addLog({ tone: 'error', title: label, detail: message })
  }, formatTaskError)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [clearHistoryConfirmOpen, setClearHistoryConfirmOpen] = useState(false)
  const [tutorialOpen, setTutorialOpen] = useState(false)
  const [inspect, setInspect] = useState<{ runId?: string; sourceStep?: number } | null>(null)
  const runLogOpen = inspect !== null
  const runLogDrawerRef = useRef<HTMLElement | null>(null)
  const runLogCloseButtonRef = useRef<HTMLButtonElement | null>(null)
  const { repositoryStats, repositoryStatsStatus } = useRepositoryStats(settingsOpen)
  const { storageEstimate, storageEstimateStatus } = useStorageEstimate(settingsOpen)

  const [sensitiveActionRequest, setSensitiveActionRequest] =
    useState<SensitiveActionDialogRequest | null>(null)
  const sensitiveActionResolverRef = useRef<((confirmed: boolean) => void) | null>(null)
  const requestSensitiveActionConfirmation = useCallback(
    (message: string, action: AgentAction) => {
      sensitiveActionResolverRef.current?.(false)

      return new Promise<boolean>((resolve) => {
        sensitiveActionResolverRef.current = resolve
        setSensitiveActionRequest({ action, message })
      })
    },
    [],
  )
  const settleSensitiveActionRequest = useCallback((confirmed: boolean) => {
    if (!sensitiveActionResolverRef.current) return
    sensitiveActionResolverRef.current(confirmed)
    sensitiveActionResolverRef.current = null
    setSensitiveActionRequest(null)
    if (confirmed) {
      appendAuditEntry({ type: 'sensitive_action_confirmed', timestamp: Date.now() })
    } else {
      appendAuditEntry({ type: 'sensitive_action_cancelled', timestamp: Date.now() })
    }
  }, [])
  // The connection can disappear while an agent is awaiting a model response or user approval.
  const stopOnDisconnectRef = useRef<(() => void) | null>(null)
  const resetPendingStep = useCallback(() => {
    stopOnDisconnectRef.current?.()
    settleSensitiveActionRequest(false)
    setPendingStep(null)
  }, [settleSensitiveActionRequest])
  const device = useDeviceController({
    addLog,
    backend,
    createBackend,
    beforeDirectAction: routes.beforeDirectAction,
    busyTask,
    confirmSensitiveActionRequest: requestSensitiveActionConfirmation,
    copy,
    initialSettings: settings,
    modelConfig: runtimeModel,
    onPendingStepReset: resetPendingStep,
    runTask,
  })
  const currentAppLabel = device.currentApp
    ? formatCurrentAppLabel(device.currentApp, copy)
    : copy.unknownApp
  const {
    actionSettleMs,
    confirmSensitiveActions,
    doubleTapIntervalMs,
    keyboardStepMs,
    preferAdbKeyboard,
    safetyStrictness,
    unrestrictedMode,
  } = device.options

  // Unrestricted-mode enable confirmation: gate the interactive toggle behind a
  // dialog so a single checkbox click cannot silently arm autonomous execution
  // of sensitive operations. Settings imports cannot arm it at all —
  // mergeImportedSettings never enables unrestricted mode.
  const [unrestrictedConfirmOpen, setUnrestrictedConfirmOpen] = useState(false)
  const unrestrictedResolverRef = useRef<((confirmed: boolean) => void) | null>(null)
  const requestUnrestrictedModeConfirmation = useCallback(() => {
    unrestrictedResolverRef.current?.(false)
    return new Promise<boolean>((resolve) => {
      unrestrictedResolverRef.current = resolve
      setUnrestrictedConfirmOpen(true)
    })
  }, [])
  const settleUnrestrictedModeConfirmation = useCallback((confirmed: boolean) => {
    unrestrictedResolverRef.current?.(confirmed)
    unrestrictedResolverRef.current = null
    setUnrestrictedConfirmOpen(false)
  }, [])
  const handleUnrestrictedModeChange = useCallback(
    (value: boolean) => {
      if (!value) {
        appendAuditEntry({
          type: 'unrestricted_mode_disabled',
          timestamp: Date.now(),
        })
        device.actions.onUnrestrictedModeChange(false)
        return
      }
      void requestUnrestrictedModeConfirmation().then((confirmed) => {
        if (!confirmed) {
          return
        }
        appendAuditEntry({
          type: 'unrestricted_mode_enabled',
          timestamp: Date.now(),
        })
        device.actions.onUnrestrictedModeChange(true)
      })
    },
    [device.actions, requestUnrestrictedModeConfirmation],
  )
  const hasModelConfig = Boolean(
    runtimeModel.apiKey && runtimeModel.model && isValidBaseUrl(runtimeModel.baseUrl),
  )
  const webUsbAvailable = isWebUsbSupported()
  const agentReady = device.connected && hasModelConfig
  // Once the workspace opens, losing a connection must not unmount it and discard drafts.
  const showSetupHome = !agentReady && !setupDismissed
  if (agentReady && !setupDismissed) setSetupDismissed(true)
  const isAgentRunning = busyTask?.id === 'run-agent'
  const handleEnterWorkspace = useCallback(() => {
    dismissSetup()
    setWorkspaceTab('chat')
  }, [dismissSetup])
  const handleConfigureModelFromSetup = useCallback(() => {
    dismissSetup()
    setWorkspaceTab('chat')
    setSettingsOpen(false)
    setTutorialOpen(false)
    setInspect(null)
    openConfigTarget('model')
  }, [dismissSetup, openConfigTarget])
  const handleConfigureDeviceFromSetup = useCallback(() => {
    dismissSetup()
    setWorkspaceTab('phone')
    setSettingsOpen(false)
    setTutorialOpen(false)
    setInspect(null)
    openConfigTarget('device')
  }, [dismissSetup, openConfigTarget])
  const handleReadinessClick = useCallback(() => {
    if (agentReady) {
      return
    }
    if (showSetupHome) {
      return
    }
    if (!device.connected) {
      handleConfigureDeviceFromSetup()
      return
    }
    if (!hasModelConfig) {
      handleConfigureModelFromSetup()
    }
  }, [
    agentReady,
    device.connected,
    handleConfigureDeviceFromSetup,
    handleConfigureModelFromSetup,
    hasModelConfig,
    showSetupHome,
  ])
  const handleIrreversibleBlocked = useCallback((action: AgentAction, message: string) => {
    const detail = `${buildActionPreview(action)} — ${message}`
    appendAuditEntry({
      type: 'irreversible_action_blocked',
      timestamp: Date.now(),
      detail,
    })
  }, [])
  const currentSettings = useMemo<AppSettings>(
    () => ({
      actionProtocol,
      modelConfig,
      maxSteps,
      memoryEnabled,
      taskNotificationsEnabled,
      preferAdbKeyboard,
      confirmSensitiveActions,
      unrestrictedMode,
      safetyStrictness,
      screenBlackoutDuringAutoControl,
      streamResponses,
      disabledActionTools,
      actionSettleMs,
      doubleTapIntervalMs,
      keyboardStepMs,
      themeMode,
      languageMode,
    }),
    [
      actionProtocol,
      actionSettleMs,
      confirmSensitiveActions,
      disabledActionTools,
      doubleTapIntervalMs,
      keyboardStepMs,
      languageMode,
      maxSteps,
      memoryEnabled,
      modelConfig,
      preferAdbKeyboard,
      safetyStrictness,
      screenBlackoutDuringAutoControl,
      streamResponses,
      taskNotificationsEnabled,
      themeMode,
      unrestrictedMode,
    ],
  )
  const currentSettingsRef = useLatestValue(currentSettings)
  const busyTaskRef = useLatestValue(busyTask)
  useDocumentPreferences(themeMode, activeLocale)
  useBusyTaskDocumentTitle(busyTask)
  usePersistedSettings(currentSettings, undefined, () => {
    pushToast({ tone: 'warn', title: copy.settingsNotSaved, durationMs: 12000 })
  }, applySettings)
  const modalOverlayOpen =
    settingsOpen ||
    configSidebarOpen ||
    runLogOpen ||
    clearHistoryConfirmOpen ||
    sensitiveActionRequest !== null
  useBodyOverflow(modalOverlayOpen)
  const rememberMemory = useCallback(
    (information: string) => {
      // Memory is injected into every later prompt, so a credential that lands
      // here is a credential sent to the model provider for good.
      const category = sensitiveCategory(information)
      if (category || isSensitiveMemory(information)) {
        addLog({ tone: 'warn', title: copy.memoryRejectedSensitive, detail: category ?? undefined })
        return
      }
      // A different tab may have edited the library since this task began.
      const current = loadMemoryItems()
      const next = addAutomaticMemory(current, information)
      if (!next) {
        pushToast({ tone: 'warn', title: copy.memoryFull })
        return
      }
      if (!saveMemoryItems(next, undefined, current)) {
        pushToast({ tone: 'warn', title: copy.memoryNotSaved })
        return
      }
      setMemoryItems(next)
    },
    [addLog, copy.memoryFull, copy.memoryNotSaved, copy.memoryRejectedSensitive, pushToast],
  )
  const handleTaskNotificationsEnabledChange = useCallback(
    async (enabled: boolean) => {
      if (!enabled) {
        setTaskNotificationsEnabled(false)
        return
      }

      const permission = await requestTaskNotificationPermission()
      const granted = permission === 'granted'
      setTaskNotificationsEnabled(granted)
      if (!granted) {
        pushToast({ tone: 'warn', title: copy.notificationPermissionDenied })
      }
    },
    [copy.notificationPermissionDenied, pushToast],
  )
  const handleRunEndNotification = useCallback(
    (notification: { title: string; detail?: string }) => {
      if (!currentSettingsRef.current.taskNotificationsEnabled) {
        return
      }

      showTaskNotification({
        title: notification.title,
        detail: notification.detail,
      })
    },
    [currentSettingsRef],
  )
  useEffect(
    () => () => {
      sensitiveActionResolverRef.current?.(false)
      unrestrictedResolverRef.current?.(false)
    },
    [],
  )

  const {
    activeThreadId,
    historyPersistent,
    clearHistoryThreads,
    conversation,
    deleteHistoryThread: deleteStoredHistoryThread,
    ensureSession,
    exportChatHistory,
    importChatHistory,
    interactionItems,
    loadHistoryMessages,
    refreshThreadSummaries,
    selectHistoryThread: selectStoredHistoryThread,
    sessionSummary,
    startNewSession,
    syncConversation,
    threadSummaries,
  } = useAgentSessionHistory({
    addLog,
    copy,
    currentSettings,
    initialSettings: settings,
    onSessionStateChange: device.applySessionDeviceState,
    getDraft: chatDrafts.get,
  })
  const restoreUnsent = useCallback((message: string, id: string) => {
    // Use the chat selected by the failed save, never a later user selection.
    const draft = chatDrafts.get(id)
    if (draft !== message) chatDrafts.set(id, draft.trim() ? `${draft}\n${message}` : message)
    pushToast({ tone: 'warn', title: copy.messageUnsent })
  }, [chatDrafts, copy.messageUnsent, pushToast])
  const {
    automationReady,
    confirmingPhone,
    settlePhone,
    runAutomationTask,
    queue,
    executePendingStep,
    pauseCurrentRun,
    queuedChatMessageCount,
    resumeRun,
    runPausing,
    runStopping,
    runId,
    supplements,
    exchange,
    resolveExchange,
    stopCurrentRun,
    submitChatMessage,
  } = useAgentRunController({
    activeThreadId,
    actionToolRegistry,
    actionProtocol,
    addLog,
    appCards,
    backend: device.activeBackend,
    deviceKey: device.taskDeviceKey,
    connectionSignal: device.connectionSignal,
    busyTask,
    canRunAgent: agentReady,
    historyPersistent,
    client,
    copy,
    customTools,
    device,
    ensureSession,
    maxSteps,
    memoryEnabled,
    memoryItems,
    modelConfig: runtimeModel,
    onMemoryItem: rememberMemory,
    onQueuedMessageUnsent: restoreUnsent,
    onRunEndNotification: handleRunEndNotification,
    pendingStep,
    runTask,
    setError,
    setPendingStep,
    secrets: secretRecords,
    safetyStrictness,
    screenBlackoutDuringAutoControl,
    streamResponses,
    syncConversation,
    unrestrictedMode,
    onIrreversibleBlocked: handleIrreversibleBlocked,
  })
  useEffect(() => {
    stopOnDisconnectRef.current = stopCurrentRun
  }, [stopCurrentRun])
  const automations = useAutomations({
    ready: automationReady && !routes.recording && !routes.playing,
    busy: Boolean(busyTask), deviceId: device.taskDeviceKey?.startsWith('sha256:') ? device.taskDeviceKey : undefined,
    deviceName: device.state.deviceInfo?.name, threadId: activeThreadId,
    runAutomationTask, stop: () => { stopCurrentRun(); settleSensitiveActionRequest(false) },
    onStart: manual => {
      if (manual) closeStudio()
      handleEnterWorkspace()
    },
  })
  const phoneLabel = `${device.state.deviceInfo?.name} · ${device.taskDeviceKey?.slice(-6)}`
  const originalPhone = device.findTaskPhone(ensureSession().deviceBinding?.key)
  const openStudio = (page: StudioPage) => {
    setTutorialOpen(false)
    setConfigSidebarOpen(false)
    setHistorySidebarOpen(false)
    setInspect(null)
    setSettingsOpen(false)
    setStudio(page)
  }
  function sendMessage(message: string, mode?: ChatSubmissionMode, targetRunId?: string) {
    if (routes.recording) routes.stop()
    const receipt: ChatReceipt = { status: 'unsent' }
    void submitChatMessage(message, mode, targetRunId, receipt).catch(() => setError(copy.chatThreadClaimFailed)).finally(() => {
      if (receipt.status === 'saved') {
        pushToast({ tone: 'warn', title: device.connected ? copy.messageSavedNeedsModel : copy.messageSavedNeedsDevice })
      } else if (receipt.status === 'unsent') {
        restoreUnsent(message, receipt.draftId ?? activeThreadId)
      }
    })
  }
  const appendDraft = (text: string) => {
    const existing = chatDrafts.get(activeThreadId)
    chatDrafts.set(activeThreadId, existing.trim() ? `${existing}\n${text}` : text)
    closeStudio()
    handleEnterWorkspace()
    requestAnimationFrame(focusChatComposer)
  }
  const runLogLabels = useMemo(
    () => ({
      clear: copy.clear,
      closeScreenshotPreview: copy.closeScreenshotPreview,
      empty: copy.noEvents,
      emptyHint: copy.runLogIdleHint,
      executionResult: copy.stepExecutionResult,
      expandedScreenshotFor: (title: string) => `${copy.expandedAndroidScreenshot}: ${title}`,
      failureClass: copy.failureClassLabel,
      modelOutput: copy.stepModelOutput,
      openScreenshotFor: copy.openScreenshotFor,
      parsedAction: copy.stepParsedAction,
      resetScreenshotZoom: copy.resetScreenshotZoom,
      screenshotDialogFor: copy.screenshotDialogFor,
      screenshotFor: (title: string) => `${copy.androidScreenshot}: ${title}`,
      screenshotZoomControls: copy.screenshotZoomControls,
      step: (step: number) => `${copy.step} ${step}`,
      title: copy.runLog,
      zoomInScreenshot: copy.zoomInScreenshot,
      zoomOutScreenshot: copy.zoomOutScreenshot,
    }),
    [copy],
  )
  const handleTestModelConnection = useCallback(async (signal?: AbortSignal) => {
    const proxyToken =
      !isGeminiProvider(runtimeModel.provider) && OPENAI_PROXY_URL && OPENAI_PROXY_TOKEN_URL
        ? await fetchProxyToken(OPENAI_PROXY_TOKEN_URL)
        : undefined
    return testModelConnection({
      modelConfig: runtimeModel,
      signal,
      proxyToken,
      proxyUrl: OPENAI_PROXY_URL,
    })
  }, [runtimeModel])

  const handleOpenConfigTarget = useCallback(
    (target: Parameters<typeof openConfigTarget>[0]) => {
      setSettingsOpen(false)
      setTutorialOpen(false)
      setInspect(null)
      setHistorySidebarOpen(false)
      openConfigTarget(target)
    },
    [openConfigTarget],
  )
  const handleOpenConfig = useCallback(() => {
    // The drawer only exists inside the workspace branch. Opening it from the setup
    // page used to flip aria-expanded and render nothing, leaving a dead toggle.
    dismissSetup()
    setSettingsOpen(false)
    setTutorialOpen(false)
    setInspect(null)
    setHistorySidebarOpen(false)
    setConfigSidebarOpen((current) => !current)
  }, [dismissSetup])
  const handleToggleInspect = useCallback(() => {
    // Same as handleOpenConfig: the run-log drawer lives in the workspace branch.
    dismissSetup()
    setSettingsOpen(false)
    setTutorialOpen(false)
    setConfigSidebarOpen(false)
    setHistorySidebarOpen(false)
    setInspect((current) => current ? null : {})
  }, [dismissSetup])
  const handleOpenRunLog = useCallback((targetRunId?: string, sourceStep?: number) => {
    setInspect({ runId: targetRunId, sourceStep })
  }, [])
  const handleSelectWorkspaceTab = useCallback((tab: WorkspaceTab) => {
    setWorkspaceTab(tab)
    if (tab === 'phone') setHistorySidebarOpen(false)
  }, [])

  function updateConfig<Key extends keyof ModelConfig>(key: Key, value: ModelConfig[Key]) {
    setModelConfig((current) => {
      return { ...current, [key]: value }
    })
  }

  function updateMaxSteps(value: number) {
    setMaxSteps((current) => normalizeMaxSteps(value, current))
  }

  function applySettings(next: AppSettings) {
    setModelConfig(next.modelConfig)
    setActionProtocol(next.actionProtocol)
    setDisabledActionTools(next.disabledActionTools)
    setMaxSteps(next.maxSteps)
    setMemoryEnabled(next.memoryEnabled)
    setScreenBlackoutDuringAutoControl(next.screenBlackoutDuringAutoControl)
    setStreamResponses(next.streamResponses)
    setTaskNotificationsEnabled(next.taskNotificationsEnabled)
    setThemeMode(next.themeMode)
    setLanguageMode(next.languageMode)
    device.actions.onPreferAdbKeyboardChange(next.preferAdbKeyboard)
    device.actions.onConfirmSensitiveActionsChange(next.confirmSensitiveActions)
    device.actions.onUnrestrictedModeChange(next.unrestrictedMode)
    device.actions.onSafetyStrictnessChange(next.safetyStrictness)
    device.actions.onActionSettleMsChange(next.actionSettleMs)
    device.actions.onDoubleTapIntervalMsChange(next.doubleTapIntervalMs)
    device.actions.onKeyboardStepMsChange(next.keyboardStepMs)
  }

  async function handleExportChatHistory() {
    const result = await exportChatHistory()
    if (!result) {
      pushToast({ tone: 'warn', title: copy.historyExportFailed })
      return
    }
    downloadJsonFile('webdroid-agent-chat-history.json', {
      type: 'webdroid-agent-chat-history',
      version: 1,
      exportedAt: Date.now(),
      data: { threads: result.threads },
    })
    addLog({ tone: 'info', title: copy.chatHistoryExported(result.count) })
    pushToast({ tone: 'ok', title: copy.chatHistoryExported(result.count) })
  }

  function handleExportTrajectory(requestedRunId?: string) {
    const session = ensureSession()
    const runId = requestedRunId ?? session.currentRunId ?? session.runs?.at(-1)?.runId ??
      groupChatItems(interactionItems).findLast((item) => item.type === 'run')?.runId
    if (!runId || !getThreadRun(session, runId)) {
      addLog({ tone: 'warn', title: copy.exportTrajectoryUnavailable })
      pushToast({ tone: 'warn', title: copy.exportTrajectoryUnavailable })
      return
    }
    // Use the recorded model and leave prompt context and provider diagnostics out of the file.
    downloadJsonFile(
      'webdroid-agent-trajectory.json',
      buildTrajectoryArtifact({ thread: session, runId }),
    )
    addLog({ tone: 'info', title: copy.trajectoryExported })
    pushToast({ tone: 'ok', title: copy.trajectoryExported })
  }

  async function handleImportChatHistory() {
    let parsed: unknown
    try {
      parsed = await pickAndReadJsonFile()
    } catch (caught) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      addLog({ tone: 'warn', title: copy.importInvalidFile, detail })
      pushToast({ tone: 'warn', title: copy.importInvalidFile, detail })
      return
    }
    if (parsed === null) {
      return
    }
    const threads = parseChatHistoryImport(parsed)
    if (threads.length === 0) {
      addLog({ tone: 'warn', title: copy.importInvalidFile })
      pushToast({ tone: 'warn', title: copy.importInvalidFile })
      return
    }
    if (busyTaskRef.current) {
      pushToast({ tone: 'warn', title: copy.waitForCurrentRun })
      return
    }
    await runTask('update-history', copy.importChatHistory, async () => {
      const previous = ensureSession()
      const imported = await importChatHistory(threads)
      if (previous !== ensureSession()) setPendingStep(null)
      pushToast({
        tone: imported === threads.length ? 'ok' : 'warn',
        title: imported > 0 ? copy.chatHistoryImported(imported) : copy.historyUpdateFailed,
        detail: imported > 0 && imported < threads.length ? copy.historyUpdateFailed : undefined,
      })
    })
  }

  function handleExportSettings() {
    downloadJsonFile('webdroid-agent-settings.json', {
      type: 'webdroid-agent-settings',
      version: 1,
      exportedAt: Date.now(),
      data: createSettingsExportData(currentSettings),
    })
    addLog({ tone: 'info', title: copy.settingsExported })
    pushToast({ tone: 'ok', title: copy.settingsExported })
  }

  async function handleImportSettings() {
    let parsed: unknown
    try {
      parsed = await pickAndReadJsonFile()
    } catch (caught) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      addLog({ tone: 'warn', title: copy.importInvalidFile, detail })
      pushToast({ tone: 'warn', title: copy.importInvalidFile, detail })
      return
    }
    if (parsed === null) {
      return
    }
    const current = currentSettingsRef.current
    const importedSettings = parseSettingsFile(parsed, current)
    if (!importedSettings) {
      addLog({ tone: 'warn', title: copy.importInvalidFile })
      pushToast({ tone: 'warn', title: copy.importInvalidFile })
      return
    }
    applySettings(mergeImportedSettings(current, importedSettings))
    addLog({ tone: 'info', title: copy.settingsImported })
    pushToast({ tone: 'ok', title: copy.settingsImported })
  }

  function startNewChat() {
    if (busyTask) return
    setPendingStep(null)
    setHistorySidebarOpen(false)
    setWorkspaceTab('chat')
    setInspect(null)
    startNewSession()
    addLog({ tone: 'info', title: copy.newChatStarted })
  }

  function requestClearChatHistory() {
    setClearHistoryConfirmOpen(true)
  }

  function handleReopenSetup() {
    setSettingsOpen(false)
    setTutorialOpen(false)
    setConfigSidebarOpen(false)
    setInspect(null)
    setHistorySidebarOpen(false)
    setSetupDismissed(false)
    setWorkspaceTab('chat')
    try {
      globalThis.localStorage?.removeItem('webdroid-setup-dismissed')
    } catch {
      // Ignore storage failures; the in-memory flag still reopens the wizard.
    }
  }

  function handleClearRunLog() {
    clearLogs()
    pushToast({ tone: 'info', title: copy.runLogCleared })
  }

  async function confirmClearChatHistory() {
    setClearHistoryConfirmOpen(false)
    if (busyTask) {
      pushToast({ tone: 'warn', title: copy.waitForCurrentRun })
      return
    }
    await runTask('update-history', copy.clearChatHistory, async () => {
      if (await clearHistoryThreads()) {
        chatDrafts.clear()
        voiceDrafts.clear()
        setPendingStep(null)
        setHistorySidebarOpen(false)
        pushToast({ tone: 'ok', title: copy.chatHistoryCleared })
      } else {
        pushToast({ tone: 'warn', title: copy.historyUpdateFailed })
      }
    })
  }

  async function selectHistoryThread(threadId: string) {
    if (busyTask) {
      return false
    }

    const restored = await selectStoredHistoryThread(threadId)
    if (restored) {
      setPendingStep(null)
      setHistorySidebarOpen(false)
      setWorkspaceTab('chat')
      setInspect(null)
    }
    return restored
  }

  async function deleteHistoryThread(threadId: string) {
    if (busyTask) {
      return
    }

    await runTask('update-history', copy.deleteThreadAction, async () => {
      const result = await deleteStoredHistoryThread(threadId)
      if (result.deleted) {
        chatDrafts.set(threadId, '')
        voiceDrafts.delete(threadId)
      }
      if (result.resetActiveThread) setPendingStep(null)
      if (!result.deleted) pushToast({ tone: 'warn', title: copy.historyUpdateFailed })
    })
  }

  function openSettings() {
    setTutorialOpen(false)
    setConfigSidebarOpen(false)
    setInspect(null)
    setHistorySidebarOpen(false)
    setSettingsOpen(true)
  }

  function toggleTutorial() {
    setSettingsOpen(false)
    setConfigSidebarOpen(false)
    setInspect(null)
    setHistorySidebarOpen(false)
    setTutorialOpen((current) => !current)
  }

  function handleStopRun() {
    if (automations.running) automations.stop()
    else stopCurrentRun()
    settleSensitiveActionRequest(false)
  }

  function handlePauseRun() {
    pauseCurrentRun()
  }

  function handleResumeRun() {
    if (!agentReady) {
      handleReadinessClick()
      return
    }
    if (routes.recording) routes.stop()
    void resumeRun()
  }

  // Escape is owned by the top-most overlay (see overlayStack). Bare Escape no
  // longer stops an agent run; the explicit Stop controls remain available.
  // Every modal and drawer registers an overlay layer, including the ones owned by
  // child components (installed apps, screenshot lightbox, fullscreen preview). This
  // is the authoritative "something is open" signal; the old hand-written list of
  // flags missed those, so the shortcuts fired straight through them.
  const openOverlays = useOpenOverlayCount()
  // The config drawer and the run-log drawer are overlays themselves, and their own
  // shortcut must still be able to close them.
  const overlaysBlockingConfigToggle = openOverlays - (configSidebarOpen ? 1 : 0)
  const overlaysBlockingRunLogToggle = openOverlays - (runLogOpen ? 1 : 0)

  const focusAfterNavigation = useRef(false)
  useEffect(() => {
    if (focusAfterNavigation.current && !showSetupHome && workspaceTab === 'chat') {
      focusAfterNavigation.current = false
      focusChatComposer()
    }
  }, [showSetupHome, workspaceTab])
  useHotkeys([
    {
      handler: () => {
        if (openOverlays !== 0) return
        if (showSetupHome || workspaceTab !== 'chat') {
          focusAfterNavigation.current = true
          handleEnterWorkspace()
        } else {
          focusChatComposer()
        }
      },
      key: 'k',
      metaOrCtrl: true,
    },
    {
      handler: () => {
        if (overlaysBlockingConfigToggle === 0) {
          handleOpenConfig()
        }
      },
      key: 'b',
      metaOrCtrl: true,
    },
    {
      handler: () => {
        if (overlaysBlockingRunLogToggle === 0) {
          handleToggleInspect()
        }
      },
      key: 'j',
      metaOrCtrl: true,
    },
  ])

  useOverlayLayer(runLogOpen, () => setInspect(null))
  // Keep Escape handling active while the lazy configuration drawer loads.
  useOverlayLayer(configSidebarOpen, () => setConfigSidebarOpen(false))
  useDialogFocusTrap({
    active: runLogOpen,
    containerRef: runLogDrawerRef,
    initialFocusRef: runLogCloseButtonRef,
  })

  return (
    <AppProvider value={appContextValue}>
      <main
        className={[
          'app-shell',
          isAgentRunning ? 'app-shell-running' : '',
          showSetupHome ? 'app-shell-setup' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <AppTopbar
          toolsLabel={zh ? '工具中心' : 'Tools'}
          onTools={() => openStudio('home')}
          toolsOpen={studio !== null}
          deviceConnected={device.connected}
          hasModelConfig={hasModelConfig}
          isAgentRunning={isAgentRunning}
          isConfigOpen={configSidebarOpen}
          isInspectOpen={runLogOpen}
          isSettingsOpen={settingsOpen}
          isTutorialOpen={tutorialOpen}
          latestLogTitle={!inspect?.runId ? logs[0]?.title ?? null : null}
          modelLabel={modelConfig.model}
          runningStep={sessionSummary?.stepNumber ?? null}
          onOpenConfig={handleOpenConfig}
          onOpenInspect={handleToggleInspect}
          onOpenSettings={openSettings}
          onReopenSetup={agentReady || showSetupHome ? undefined : handleReopenSetup}
          onToggleTheme={() => {
            const dark = themeMode === 'dark' || (themeMode === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches)
            setThemeMode(dark ? 'light' : 'dark')
          }}
          onReadinessClick={showSetupHome ? undefined : handleReadinessClick}
          onPauseRun={handlePauseRun}
          onStopRun={handleStopRun}
          runPausing={runPausing}
          runStopping={runStopping}
          onToggleTutorial={toggleTutorial}
        />

        <Suspense
          fallback={
            <div className="panel-loading" role="status">
              {copy.loadingPanel}
            </div>
          }
        >
          {settingsOpen ? (
            <SettingsDialog
              copy={copy}
              historyLocked={Boolean(busyTask)}
              appCardsJson={appCardsJson}
              appCardsJsonError={appCardsJsonError}
              customToolsJson={customToolsJson}
              customToolsJsonError={customToolsJsonError}
              languageMode={languageMode}
              maxSteps={maxSteps}
              taskNotificationsEnabled={taskNotificationsEnabled}
              disabledActionTools={disabledActionTools}
              onAppCardsJsonChange={updateAppCardsJson}
              onCustomToolsJsonChange={updateCustomToolsJson}
              onDisabledActionToolsChange={setDisabledActionTools}
              onClearChatHistory={requestClearChatHistory}
              onClearRunLog={handleClearRunLog}
              onClose={() => setSettingsOpen(false)}
              onExportChatHistory={() => {
                void handleExportChatHistory()
              }}
              onExportTrajectory={() => handleExportTrajectory()}
              onExportSettings={handleExportSettings}
              onImportChatHistory={() => {
                void handleImportChatHistory()
              }}
              onImportSettings={() => {
                void handleImportSettings()
              }}
              onLanguageModeChange={setLanguageMode}
              onMaxStepsChange={updateMaxSteps}
              onReopenSetup={agentReady ? undefined : handleReopenSetup}
              onResetAppCards={resetAppCards}
              onSecretRecordsJsonChange={updateSecretRecordsJson}
              onTaskNotificationsEnabledChange={(value: boolean) => {
                void handleTaskNotificationsEnabledChange(value)
              }}
              onThemeModeChange={setThemeMode}
              repositoryStats={repositoryStats}
              repositoryStatsStatus={repositoryStatsStatus}
              storageEstimate={storageEstimate}
              storageEstimateStatus={storageEstimateStatus}
              secretRecordsJson={secretRecordsJson}
              secretRecordsJsonError={secretRecordsJsonError}
              themeMode={themeMode}
            />
          ) : null}

          {tutorialOpen ? (
            <TutorialPanel copy={copy} onClose={() => setTutorialOpen(false)} />
          ) : null}
        </Suspense>

        {studio && <Suspense fallback={<div className="panel-loading" role="status">{copy.loadingPanel}</div>}>
          <Studio zh={zh} initial={studio} close={closeStudio}
            ask={{ zh, screen: device.connected && !device.frameStale ? device.displayedScreenshot : null,
              onRefresh: device.connected ? device.actions.onCaptureScreen : undefined,
              refreshing: busyTask?.id === 'capture-screen', busy: Boolean(busyTask), onDraft: appendDraft,
              client, model: runtimeModel, ready: hasModelConfig }}
            voice={{ zh, phone: device.taskDeviceKey, getDraft: () => voiceDrafts.get(activeThreadId),
              onDraftChange: (draft?: VoiceDraft) => {
                if (draft) voiceDrafts.set(activeThreadId, draft)
                else voiceDrafts.delete(activeThreadId)
              }, onDraft: appendDraft, onSend: automationReady && !automations.running && !routes.recording
              ? (text: string) => { closeStudio(); handleEnterWorkspace(); sendMessage(text) } : undefined }}
            plans={automations} queue={queue}
            routes={{ zh, routes, device, runTask, blocked: Boolean(pendingStep || automations.running || queue.items.length),
              onClose: () => { closeStudio(); dismissSetup(); setWorkspaceTab('phone') } }}
            models={{ zh, router: modelRouter, modelConfig: runtimeModel }}
            memory={{ zh, items: memoryItems, enabled: memoryEnabled, onEnable: setMemoryEnabled,
              onSave: (next: string[]) => {
                if (!saveMemoryItems(next, undefined, memoryItems)) return false
                setMemoryItems(next)
                return true
              } }}
            knowledge={{ zh, cards: appCards, onChange: updateAppCardsJson, error: appCardsJsonError }}
            results={{ zh, thread: ensureSession(), onDraft: appendDraft }}
          />
        </Suspense>}
        {sensitiveActionRequest ? (
          <Suspense fallback={null}>
            <SensitiveActionDialog
              copy={copy}
              request={sensitiveActionRequest}
              onCancel={() => settleSensitiveActionRequest(false)}
              onConfirm={() => settleSensitiveActionRequest(true)}
            />
          </Suspense>
        ) : null}

        <Suspense fallback={null}>
          <ConfirmDialog
            cancelLabel={copy.cancel}
            confirmLabel={copy.clearChatHistoryConfirmAction}
            danger
            message={copy.clearChatHistoryConfirmMessage}
            onCancel={() => setClearHistoryConfirmOpen(false)}
            onConfirm={() => {
              void confirmClearChatHistory()
            }}
            open={clearHistoryConfirmOpen}
            title={copy.clearChatHistoryConfirmTitle}
          />
        </Suspense>

        {confirmingPhone && <Suspense fallback={null}>
          <ConfirmDialog
            open
            title={zh ? '确认原手机' : 'Confirm the original phone'}
            message={zh
              ? `这条旧记录或导入记录没有设备信息。请确认「${phoneLabel}」是上次执行任务的手机。继续后，任务将绑定到这台手机。`
              : `This older or imported chat has no phone assignment. Confirm that “${phoneLabel}” is the original phone. Continuing assigns the task to it.`}
            cancelLabel={copy.cancel}
            confirmLabel={zh ? '确认并继续' : 'Confirm and continue'}
            onCancel={() => settlePhone(false)}
            onConfirm={() => settlePhone(true)}
          />
        </Suspense>}

        {unrestrictedConfirmOpen ? (
          <Suspense fallback={null}>
            <UnrestrictedModeConfirmDialog
              copy={copy}
              onCancel={() => settleUnrestrictedModeConfirmation(false)}
              onConfirm={() => settleUnrestrictedModeConfirmation(true)}
            />
          </Suspense>
        ) : null}

        {(routes.recording || routes.playing || automations.running) && <div className="studio-live" role="status">
          <button type="button" onClick={() => openStudio(automations.running ? 'plans' : 'routes')}>
            {automations.running ? `${automations.running.title} · ${automations.running.step}/${automations.running.total}`
              : `${routes.recording ? (zh ? '正在示范' : 'Recording') : routes.paused ? (zh ? '已暂停回放' : 'Paused') : (zh ? '正在回放' : 'Replaying')} · ${routes.stepCount}`}
          </button>
          <button type="button" onClick={() => {
            if (automations.running) automations.stop()
            else { routes.stop(); openStudio('routes') }
          }}>{zh ? '停止' : 'Stop'}</button>
        </div>}
        {error ? (
          <div className="alert" role="alert">
            <AlertTriangle size={18} />
            <span>{error}</span>
            {error === copy.wrongTaskDevice && (
              <button type="button" className="alert-device" disabled={Boolean(busyTask)} onClick={() => {
                if (originalPhone) void device.devices.selectDevice(originalPhone)
                else openStudio('devices')
              }}>
                {originalPhone ? (zh ? '切回原手机' : 'Switch back') : (zh ? '设备管理' : 'Devices')}
              </button>
            )}
            <button
              type="button"
              className="alert-dismiss"
              aria-label={copy.dismissNotification}
              title={copy.dismissNotification}
              onClick={() => setError(null)}
            >
              ×
            </button>
          </div>
        ) : null}

        {showSetupHome ? (
          <SetupHome
            busyTask={busyTask}
            deviceConnected={device.connected}
            hasModelConfig={hasModelConfig}
            onConnectDevice={webUsbAvailable ? device.actions.onConnectDevice : undefined}
            onConfigureModel={handleConfigureModelFromSetup}
            onTryExample={() => appendDraft(copy.quickStartPrompts[0])}
            onSkipToWorkspace={handleEnterWorkspace}
          />
        ) : (
          <>
            <nav className="workspace-mobile-tabs" aria-label={copy.workspaceTabs}>
              <button
                type="button"
                className={workspaceTab === 'chat' ? 'workspace-mobile-tab active' : 'workspace-mobile-tab'}
                aria-current={workspaceTab === 'chat' ? 'page' : undefined}
                onClick={() => handleSelectWorkspaceTab('chat')}
              >
                <MessageSquare size={16} aria-hidden="true" />
                {copy.workspaceTabChat}
              </button>
              <button
                type="button"
                className={workspaceTab === 'phone' ? 'workspace-mobile-tab active' : 'workspace-mobile-tab'}
                aria-current={workspaceTab === 'phone' ? 'page' : undefined}
                onClick={() => handleSelectWorkspaceTab('phone')}
              >
                <Smartphone size={16} aria-hidden="true" />
                {copy.workspaceTabPhone}
              </button>
            </nav>

            <section
              className={[
                'workspace',
                isAgentRunning ? 'workspace-running' : '',
                `workspace-tab-${workspaceTab}`,
              ]
                .filter(Boolean)
                .join(' ')}
              ref={workspaceSplitRef}
              style={
                workspaceSplitIsCustom
                  ? ({ '--workspace-split': `${workspaceSplitPercent}%` } as CSSProperties)
                  : undefined
              }
            >
              <ConversationPanel
                onVoice={() => openStudio('voice')}
                onQueue={() => openStudio('queue')}
                modelLabel={modelConfig.model}
                activeThreadId={activeThreadId}
                busyTask={busyTask}
                conversation={conversation}
                deviceConnected={device.connected}
                webUsbSupported={webUsbAvailable}
                hasModelConfig={hasModelConfig}
                interactionItems={interactionItems}
                runId={runId}
                thread={ensureSession()}
                supplements={supplements}
                exchange={exchange}
                historySidebarOpen={historySidebarOpen}
                sessionSummary={sessionSummary}
                onCloseHistorySidebar={() => setHistorySidebarOpen(false)}
                onConfigureModel={handleConfigureModelFromSetup}
                onConnectDevice={webUsbAvailable ? device.actions.onConnectDevice : undefined}
                onDeleteThread={(threadId) => {
                  void deleteHistoryThread(threadId)
                }}
                onExecutePendingStep={executePendingStep}
                onOpenRunLog={handleOpenRunLog}
                onPauseRun={handlePauseRun}
                onResumeRun={handleResumeRun}
                runPausing={runPausing}
                runStopping={runStopping}
                loadHistoryMessages={loadHistoryMessages}
                refreshThreadSummaries={refreshThreadSummaries}
                onSelectThread={selectHistoryThread}
                onStartNewChat={startNewChat}
                onStopRun={handleStopRun}
                onSubmitChatMessage={sendMessage}
                onResolveExchange={resolveExchange}
                onToggleHistorySidebar={() => setHistorySidebarOpen((current) => !current)}
                pendingStep={pendingStep}
                queuedChatMessageCount={queuedChatMessageCount}
                threadSummaries={threadSummaries}
              />

              <div className="workspace-split-handle" {...workspaceSplitHandleProps}>
                <span aria-hidden="true" />
              </div>

              <div className="phone-column">
                <div className="phone-stage-chrome">
                  <span className="phone-stage-label">
                    <Smartphone size={18} aria-hidden="true" />
                    {device.devices.available.length > 1 && device.connected
                      ? <><span title={phoneLabel}>{device.state.deviceInfo?.name}</span><small>{device.taskDeviceKey?.slice(-6)}</small></>
                      : !device.connected && device.displayedScreenshot ? copy.savedScreenshot : copy.screenPreview}
                  </span>
                  {device.connected ||
                  (device.currentApp && device.currentApp !== UNKNOWN_APP_NAME) ? (
                    <div
                      className="status current-app-status phone-current-app"
                      title={`${copy.currentApp}: ${currentAppLabel}`}
                    >
                      <span className="status-label">
                        <span className="status-prefix">{copy.currentApp}: </span>
                        {currentAppLabel}
                      </span>
                    </div>
                  ) : (
                    <span className="phone-stage-idle-label">{copy.deviceNotReadyShort}</span>
                  )}
                  {sessionSummary?.stepNumber ? (
                    <span className="phone-step-chip">
                      {copy.step} {sessionSummary.stepNumber}
                      {maxSteps ? ` / ${maxSteps}` : ''}
                    </span>
                  ) : null}
                </div>
                <PhoneStage
                  busyTask={busyTask}
                  copy={copy}
                  deviceConnected={device.connected}
                  displayedScreenshot={device.displayedScreenshot}
                  frameStale={device.frameStale}
                  onCaptureScreen={device.actions.onCaptureScreen}
                  onConnectDevice={webUsbAvailable ? device.actions.onConnectDevice : undefined}
                  onRunInteractiveAction={device.connected ? device.runScreenshotAction : undefined}
                  pendingStep={pendingStep}
                  runningAgent={Boolean(
                    busyTask?.id === 'run-agent' || (device.state?.currentApp != null && pendingStep != null),
                  )}
                />
                <DeviceQuickControls
                  key={device.devices.activeId ?? 'none'}
                  busyTask={busyTask}
                  connected={device.connected}
                  copy={copy}
                  onRunDirectAction={device.actions.onRunDirectAction}
                />
              </div>
            </section>

            <Suspense fallback={<div className="panel-loading" role="status" aria-live="polite">{copy.loadingPanel}</div>}>
            <ConfigSidebar
              deviceActions={{ ...device.actions, onUnrestrictedModeChange: handleUnrestrictedModeChange }}
              deviceOptions={device.options}
              deviceState={device.state}
              isOpen={configSidebarOpen}
              memoryEnabled={memoryEnabled}
              modelConfig={modelConfig}
              actionProtocol={actionProtocol}
              onModelConfigChange={updateConfig}
              onActionProtocolChange={setActionProtocol}
              onMemoryEnabledChange={setMemoryEnabled}
              onScreenBlackoutDuringAutoControlChange={setScreenBlackoutDuringAutoControl}
              onSelectTarget={handleOpenConfigTarget}
              onStreamResponsesChange={setStreamResponses}
              onTestConnection={handleTestModelConnection}
              onToggleOpen={handleOpenConfig}
              screenBlackoutDuringAutoControl={screenBlackoutDuringAutoControl}
              streamResponses={streamResponses}
            />
            </Suspense>

            {runLogOpen ? (
              <div className="inspect-drawer-root">
                <button
                  type="button"
                  className="inspect-drawer-backdrop"
                  aria-hidden="true"
                  onClick={() => setInspect(null)}
                  tabIndex={-1}
                />
                <section
                  className="inspect-drawer panel"
                  aria-label={copy.inspect}
                  role="dialog"
                  aria-modal="true"
                  ref={runLogDrawerRef}
                >
                  <div className="inspect-drawer-header">
                    <div>
                      <span className="inspect-drawer-title">{copy.inspect}</span>
                      {!inspect.runId && logs[0]?.title ? (
                        <small className="inspect-drawer-subtitle">{logs[0].title}</small>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="button icon-button icon-button--md"
                      aria-label={copy.closeInspectPanel}
                      title={copy.closeInspectPanel}
                      onClick={() => setInspect(null)}
                      ref={runLogCloseButtonRef}
                    >
                      <X size={17} />
                    </button>
                  </div>
                  <Suspense
                    fallback={
                      <div className="log-loading" role="status">
                        {copy.loadingPanel}
                      </div>
                    }
                  >
                    <RunLog
                      logs={logs}
                      onClear={clearLogs}
                      thread={ensureSession()}
                      runId={inspect.runId}
                      sourceStep={inspect.sourceStep}
                      onExportRun={handleExportTrajectory}
                      onOpenRunLog={handleOpenRunLog}
                      labels={runLogLabels}
                    />
                  </Suspense>
                </section>
              </div>
            ) : null}
          </>
        )}
      </main>
      <Suspense fallback={null}>
        <ToastViewport
          dismissLabel={copy.dismissNotification}
          onDismiss={dismissToast}
          toasts={toasts}
        />
      </Suspense>
    </AppProvider>
  )
}

export default App
