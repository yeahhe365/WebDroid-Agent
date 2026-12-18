import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ADB_KEYBOARD_APK_URL, isAdbKeyboardInstalled } from '../adapters/adbKeyboard'
import type {
  DeviceBackend,
  DeviceInfo,
  DeviceScreenshot,
  DeviceState,
  DeviceTimingConfig,
  InstalledApp,
} from '../adapters/deviceTypes'
import { getInstalledAppDisplayName } from '../adapters/installedApps'
import { isWebUsbSupported } from '../adapters/webUsbSupport'
import { createAbortError, throwIfAborted, withAbort } from '../lib/abortSignal'
import { buildActionPreview } from '../lib/actionPreview'
import { deviceIdentityKey, isStableDeviceSerial } from '../lib/deviceIdentity'
import { deviceErrorCode, localizedErrorMessage } from '../lib/deviceErrors'
import type { AgentAction } from '../lib/actionTypes'
import type { AgentSession } from '../lib/agent'
import type { AppCopy } from '../lib/appCopy'
import type { BusyTask, BusyTaskId } from '../lib/busyTask'
import {
  formatDoctorResults,
  runDeviceDoctor,
  summarizeDoctorResults,
  type DoctorCheckResult,
} from '../lib/deviceDoctor'
import { createUnknownDeviceState, UNKNOWN_APP_NAME } from '../lib/deviceState'
import { isGeminiProvider } from '../lib/geminiTypes'
import { testModelConnection } from '../lib/modelConnectionTest'
import { OPENAI_PROXY_TOKEN_URL, OPENAI_PROXY_URL } from '../lib/openAiRuntimeConfig'
import { fetchProxyToken } from '../lib/proxyToken'
import type { ModelConfig } from '../lib/openAiTypes'
import type { LogEntryInput } from '../lib/runLogEntries'
import { formatScreenCaptureDetail, toLogScreenshot } from '../lib/runLogEntries'
import { compactScreenshotForMemory, mapActionCoordinates, modelScreenshotView } from '../lib/screenshot'
import type { AppSettings } from '../lib/settings'
import { useDeviceBackendPreferences } from './useDeviceBackendPreferences'

type RunTask = (id: BusyTaskId, label: string, action: () => Promise<void>) => Promise<void>

export type DeviceSnapshotUpdate = {
  currentApp: string
  deviceState: DeviceState
  screenshot: DeviceScreenshot
}

type ManagedBackend = DeviceBackend & {
  readonly disconnected?: Promise<void>
  readonly usbDevice?: unknown
  enableAdbKeyboard?(): Promise<string>
  setPreferAdbKeyboard(value: boolean): void
  setTimingConfig(value: DeviceTimingConfig): void
}

// A phone owns the USB transport. A selection owns only the current UI and
// command callbacks. Switching back to the same phone creates a new selection.
type Phone = { id: string; key: string; info: DeviceInfo; backend: ManagedBackend }
type Connection = { phone: Phone; controller: AbortController }
export type BeforeDirectAction = (
  action: AgentAction, signal: AbortSignal, backend: DeviceBackend, screen?: DeviceScreenshot['screen'],
) => Promise<((success: boolean) => Promise<void>) | void>

type UseDeviceControllerInput = {
  addLog: (entry: LogEntryInput) => void
  backend: ManagedBackend
  createBackend?: () => ManagedBackend
  beforeDirectAction?: BeforeDirectAction
  busyTask: BusyTask | null
  confirmSensitiveActionRequest: (
    message: string,
    action: AgentAction,
  ) => boolean | Promise<boolean>
  copy: AppCopy
  initialSettings: AppSettings
  modelConfig: ModelConfig
  onPendingStepReset: () => void
  runTask: RunTask
}

export function useDeviceController({
  addLog,
  backend: initialBackend,
  createBackend,
  beforeDirectAction,
  busyTask,
  confirmSensitiveActionRequest,
  copy,
  initialSettings,
  modelConfig,
  onPendingStepReset,
  runTask,
}: UseDeviceControllerInput) {
  const [preferAdbKeyboard, setPreferAdbKeyboard] = useState(initialSettings.preferAdbKeyboard)
  const [confirmSensitiveActions, setConfirmSensitiveActions] = useState(
    initialSettings.confirmSensitiveActions,
  )
  const [unrestrictedMode, setUnrestrictedMode] = useState(initialSettings.unrestrictedMode)
  const [safetyStrictness, setSafetyStrictness] = useState(initialSettings.safetyStrictness)
  const [actionSettleMs, setActionSettleMs] = useState(initialSettings.actionSettleMs)
  const [doubleTapIntervalMs, setDoubleTapIntervalMs] = useState(
    initialSettings.doubleTapIntervalMs,
  )
  const [keyboardStepMs, setKeyboardStepMs] = useState(initialSettings.keyboardStepMs)
  const phones = useRef(new Map<string, Phone>())
  const nextId = useRef(0)
  const [available, setAvailable] = useState<Phone[]>([])
  const [deviceError, setDeviceError] = useState('')
  const [connection, setConnection] = useState<Connection | null>(null)
  const activeRef = useRef<Connection | null>(null)
  const connectingRef = useRef<AbortController | null>(null)
  const closing = useRef(new Map<ManagedBackend, Promise<void>>())
  const deviceInfo = connection?.phone.info ?? null
  // On target loss expose its closed backend. The initial backend can still
  // be a live standby phone and must not inherit work from the lost target.
  const [backend, setBackend] = useState(initialBackend)
  const [currentApp, setCurrentApp] = useState<string>(UNKNOWN_APP_NAME)
  const [deviceState, setDeviceState] = useState<DeviceState>(() => createUnknownDeviceState())
  const [installedApps, setInstalledApps] = useState<InstalledApp[]>([])
  const [doctorResults, setDoctorResults] = useState<DoctorCheckResult[]>([])
  const [screenshot, setScreenshot] = useState<DeviceScreenshot | null>(null)
  const liveScreenshotRef = useRef<DeviceScreenshot | null>(null)
  const [frameStale, setFrameStale] = useState(false)
  const frameVersion = useRef(0)

  const connected = deviceInfo !== null
  const displayedScreenshot = useMemo(
    () => (screenshot ? modelScreenshotView(screenshot) : null),
    [screenshot],
  )

  useDeviceBackendPreferences(backend, {
    actionSettleMs,
    doubleTapIntervalMs,
    keyboardStepMs,
    preferAdbKeyboard,
  })

  const clearPreview = useCallback(() => {
    frameVersion.current += 1
    setCurrentApp(UNKNOWN_APP_NAME)
    setDeviceState(createUnknownDeviceState())
    setInstalledApps([])
    setDoctorResults([])
    liveScreenshotRef.current = null
    setFrameStale(false)
    setScreenshot(null)
  }, [])

  // A write may change the phone even if its receipt or the following read
  // fails. Revoke old gesture callbacks synchronously, keeping the last image
  // visible so normal refreshes don't reset fullscreen or zoom.
  const invalidateInteractiveFrame = useCallback(() => {
    if (!connection || activeRef.current !== connection) return
    frameVersion.current += 1
    liveScreenshotRef.current = null
    setFrameStale(true)
  }, [connection])

  const updatePreview = useCallback(
    ({ currentApp, deviceState, screenshot }: DeviceSnapshotUpdate) => {
      const retained = compactScreenshotForMemory(screenshot)
      frameVersion.current += 1
      liveScreenshotRef.current = retained
      setFrameStale(false)
      setScreenshot(retained)
      setCurrentApp(currentApp)
      setDeviceState(deviceState)
      return retained
    },
    [],
  )

  const applyDeviceSnapshot = useCallback((snapshot: DeviceSnapshotUpdate) => {
    if (connection && activeRef.current === connection) updatePreview(snapshot)
  }, [connection, updatePreview])

  const applySessionDeviceState = useCallback((session: AgentSession) => {
    // Saved screens can be viewed offline, but must never replace the live
    // target of a tap, including when a freshly opened chat has no screenshot.
    if (activeRef.current) return
    setCurrentApp(session.currentApp)
    setDeviceState(session.deviceState)
    setScreenshot(session.lastScreenshot ?? session.deviceSnapshot?.screenshot ?? null)
  }, [])

  const captureSnapshot = useCallback(async (signal: AbortSignal, source: ManagedBackend) => {
    throwIfAborted(signal)
    const version = ++frameVersion.current
    try {
      const snapshot = await withAbort(source.screenshot(), signal)
      throwIfAborted(signal)
      if (version !== frameVersion.current) throw createAbortError()
      const state = await withAbort(source.getDeviceState(), signal)
      throwIfAborted(signal)
      if (version !== frameVersion.current) throw createAbortError()
      const screenshot = updatePreview({ screenshot: snapshot, currentApp: state.app, deviceState: state })
      return { screenshot, deviceState: state }
    } catch (caught) {
      // A failed read means we can no longer vouch for the visible frame.
      // A newer write/snapshot may already own the preview, so only revoke
      // the frame when this read is still the current operation.
      if (version === frameVersion.current && !signal.aborted) {
        liveScreenshotRef.current = null
        setFrameStale(true)
      }
      throw caught
    }
  }, [updatePreview])

  const refreshDisplayedSnapshot = useCallback(async (signal?: AbortSignal) => {
    if (!connection || connection !== activeRef.current) throw createAbortError()
    const lifetime = connection.controller.signal
    return captureSnapshot(signal ? AbortSignal.any([lifetime, signal]) : lifetime, connection.phone.backend)
  }, [captureSnapshot, connection])

  const captureAndLog = useCallback(async (signal: AbortSignal, source: ManagedBackend, loadApps: boolean) => {
    const { screenshot, deviceState } = await captureSnapshot(signal, source)
    if (signal.aborted) return
    setDeviceError('')
    addLog({
      tone: 'ok',
      title: copy.screenCaptured,
      detail: formatScreenCaptureDetail(screenshot, deviceState),
      screenshot: toLogScreenshot(screenshot),
    })
    if (loadApps && source.getInstalledApps) {
      const apps = await withAbort(source.getInstalledApps(), signal).catch(() => [])
      if (!signal.aborted) setInstalledApps(apps)
    }
  }, [addLog, captureSnapshot, copy])

  const deactivate = useCallback(() => {
    const active = activeRef.current
    if (!active) return
    activeRef.current = null
    active.controller.abort()
    setConnection(null)
    clearPreview()
    onPendingStepReset()
  }, [clearPreview, onPendingStepReset])

  const closePhone = useCallback(async (phone: Phone) => {
    if (!phones.current.delete(phone.id)) return
    if (activeRef.current?.phone === phone) deactivate()
    setAvailable([...phones.current.values()])
    addLog({ tone: 'info', title: copy.deviceDisconnected, detail: phone.info.name })
    // Retire the slot immediately. Reusing a backend waits for its own close,
    // never for unrelated phones whose USB cleanup might still be pending.
    const cleanup = phone.backend.disconnect()
    closing.current.set(phone.backend, cleanup)
    try {
      await cleanup
    } finally {
      closing.current.delete(phone.backend)
    }
  }, [addLog, copy, deactivate])

  const activate = useCallback(async (phone: Phone) => {
    if (!phones.current.has(phone.id) || activeRef.current?.phone === phone) return
    deactivate()
    const active = { phone, controller: new AbortController() }
    activeRef.current = active
    clearPreview()
    setConnection(active)
    setBackend(phone.backend)
    const { signal } = active.controller
    try {
      await captureAndLog(signal, phone.backend, true)
    } catch (caught) {
      if (signal.aborted) return
      throw caught
    }
  }, [captureAndLog, clearPreview, deactivate])

  const manage = useCallback(async (id: 'connect-device' | 'disconnect-device', work: () => Promise<void>) => {
    if (activeRef.current !== connection || busyTask) return
    const label = id === 'connect-device' ? copy.connectDeviceTask : copy.disconnectDeviceTask
    await runTask(id, label, async () => {
      setDeviceError('')
      try {
        await work()
      } catch (caught) {
        if (deviceErrorCode(caught) === 'no-device-selected') {
          addLog({ tone: 'info', title: copy.deviceSelectionCancelled })
          return
        }
        setDeviceError(localizedErrorMessage(caught, copy))
        throw caught
      }
    })
  }, [addLog, busyTask, connection, copy, runTask])

  const selectDevice = (id: string) => manage('connect-device', async () => {
    const phone = phones.current.get(id)
    if (phone) await activate(phone)
  })
  const removeDevice = (id: string) => manage('disconnect-device', async () => {
    const phone = phones.current.get(id)
    if (phone) await closePhone(phone)
  })
  const disconnectDevice = useCallback(async () => {
    if (connection) await manage('disconnect-device', () => closePhone(connection.phone))
  }, [closePhone, connection, manage])

  const addDevice = useCallback(() => manage('connect-device', async () => {
    if (connectingRef.current) return
    const taken = (candidate: ManagedBackend) =>
      [...phones.current.values()].some((phone) => phone.backend === candidate)
    const source = taken(initialBackend) ? createBackend?.() : initialBackend
    if (!source || taken(source)) return
    const picker = new AbortController()
    connectingRef.current = picker
    try {
      const cleanup = closing.current.get(source)
      if (cleanup) await cleanup.catch(() => undefined)
      if (picker.signal.aborted) return
      // Only a real serial can identify a phone. An empty or placeholder serial
      // is shared by every phone of that model, so it must not exclude others.
      const info = await source.connect(new Set(
        [...phones.current.values()].map(p => p.info.serial).filter(isStableDeviceSerial),
      ))
      const key = await deviceIdentityKey(info.serial, info.name, info.hardware)
      if (picker.signal.aborted) {
        await source.disconnect()
        return
      }
      // WebUSB can offer a device that is already authorized. Do not create
      // two targets with indistinguishable serial numbers or reuse its slot.
      if (isStableDeviceSerial(info.serial) &&
          [...phones.current.values()].some((p) => p.info.serial === info.serial)) {
        await source.disconnect()
        throw new Error(`${copy.deviceAlreadyConnected} · ${info.name}`)
      }
      const phone = { id: `phone-${++nextId.current}`, key, info, backend: source }
      phones.current.set(phone.id, phone)
      setAvailable([...phones.current.values()])
      addLog({ tone: 'ok', title: copy.deviceConnected, detail: info.name })
      const onLost = () => { void closePhone(phone).catch(() => undefined) }
      void source.disconnected?.then(onLost, onLost)
      // An additional device starts in standby, including when the previous
      // target was unplugged while the browser picker was open.
      if (!connection && !activeRef.current) await activate(phone)
    } catch (caught) {
      if (!picker.signal.aborted) throw caught
    } finally {
      connectingRef.current = null
    }
  }), [activate, addLog, closePhone, connection, copy, createBackend, initialBackend, manage])

  const connectDevice = useCallback(async () => {
    if (!connection) await addDevice()
  }, [addDevice, connection])

  useEffect(() => {
    // Hardware loss must bypass the busy-task lock, even during a capture.
    const usb = getNavigatorUsb()
    const handleDisconnect = (event: unknown) => {
      const { serial, device } = readUsbDisconnectTarget(event)
      for (const phone of phones.current.values()) {
        // Phones without a usable serial can only be matched by their USB handle.
        const sameHandle = device !== null && phone.backend.usbDevice === device
        const sameSerial = serial !== null && serial === phone.info.serial
        if (sameHandle || sameSerial) void closePhone(phone).catch(() => undefined)
      }
    }
    const handlePageHide = () => {
      connectingRef.current?.abort()
      for (const phone of phones.current.values()) void closePhone(phone).catch(() => undefined)
    }
    usb?.addEventListener('disconnect', handleDisconnect)
    window.addEventListener('pagehide', handlePageHide)
    return () => {
      usb?.removeEventListener('disconnect', handleDisconnect)
      window.removeEventListener('pagehide', handlePageHide)
    }
  }, [closePhone])

  useEffect(() => () => {
    connectingRef.current?.abort()
    activeRef.current?.controller.abort()
    activeRef.current = null
    for (const phone of phones.current.values()) void phone.backend.disconnect().catch(() => undefined)
    phones.current.clear()
  }, [])

  const runConnectedTask = useCallback(async (
    id: BusyTaskId,
    label: string,
    action: (signal: AbortSignal) => Promise<void>,
  ) => {
    if (!connection || activeRef.current !== connection) return
    await runTask(id, label, async () => {
      const { signal } = connection.controller
      try {
        await action(signal)
      } catch (caught) {
        if (!signal.aborted) throw caught
      }
    })
  }, [connection, runTask])

  const captureScreen = useCallback(async () => {
    await runConnectedTask('capture-screen', copy.captureScreenTask, (signal) =>
      captureAndLog(signal, backend, installedApps.length === 0))
  }, [backend, copy, captureAndLog, installedApps.length, runConnectedTask])

  const configureAdbKeyboard = useCallback(async () => {
    await runConnectedTask('configure-adb-keyboard', copy.configureTextInput, async (signal) => {
      if (!backend.getInputMethods || !backend.installAdbKeyboard || !backend.enableAdbKeyboard) {
        throw new Error(copy.noAdbKeyboardDownloadSupport)
      }

      const inputMethods = await withAbort(backend.getInputMethods(), signal)
      throwIfAborted(signal)
      const details: string[] = []

      if (!isAdbKeyboardInstalled(inputMethods)) {
        if (typeof fetch !== 'function') {
          throw new Error(copy.noAdbKeyboardDownloadSupport)
        }

        const response = await withAbort(fetch(ADB_KEYBOARD_APK_URL), signal)
        if (!response.ok) {
          throw new Error(copy.failedToDownloadAdbKeyboard(response.status))
        }

        const apkBytes = new Uint8Array(await withAbort(response.arrayBuffer(), signal))
        throwIfAborted(signal)
        invalidateInteractiveFrame()
        details.push(await withAbort(backend.installAdbKeyboard(apkBytes, signal), signal))
      }

      throwIfAborted(signal)
      invalidateInteractiveFrame()
      details.push(await backend.enableAdbKeyboard())
      throwIfAborted(signal)
      setPreferAdbKeyboard(true)
      await refreshDisplayedSnapshot().catch(() => undefined)
      throwIfAborted(signal)
      addLog({
        tone: 'ok',
        title: copy.adbKeyboardConfigured,
        detail: details.filter(Boolean).join('\n'),
      })
    })
  }, [addLog, backend, copy, invalidateInteractiveFrame, refreshDisplayedSnapshot, runConnectedTask])

  const runDoctor = useCallback(async () => {
    if (activeRef.current !== connection) return
    await runTask('run-doctor', copy.runDoctor, async () => {
      const gemini = isGeminiProvider(modelConfig.provider)
      const results = await runDeviceDoctor({
        connected,
        device: backend,
        deviceInfo,
        fetcher: globalThis.fetch,
        isWebUsbSupported,
        modelConfig,
        probeModel: gemini || OPENAI_PROXY_URL
          ? async (config) => {
              const proxyToken = !gemini && OPENAI_PROXY_TOKEN_URL
                ? await fetchProxyToken(OPENAI_PROXY_TOKEN_URL)
                : undefined
              return testModelConnection({
                modelConfig: config,
                proxyToken,
                proxyUrl: gemini ? undefined : OPENAI_PROXY_URL,
                signal: connection?.controller.signal,
              })
            }
          : undefined,
      })
      if (activeRef.current !== connection) return
      setDoctorResults(results)
      addLog({
        tone: results.some((result) => result.status === 'error')
          ? 'error'
          : results.some((result) => result.status === 'warn')
            ? 'warn'
            : 'ok',
        title: copy.doctorSummary,
        detail: [summarizeDoctorResults(results), formatDoctorResults(results)].join('\n\n'),
      })
    })
  }, [addLog, backend, connected, connection, copy, deviceInfo, modelConfig, runTask])

  const runDirectAction = useCallback(
    async (action: AgentAction) => {
      await runConnectedTask('direct-command', copy.directCommand, async (signal) => {
        const finish = beforeDirectAction && await beforeDirectAction(action, signal, backend, liveScreenshotRef.current?.screen)
        let success = false
        try {
          throwIfAborted(signal)
          invalidateInteractiveFrame()
          const result = await backend.execute(action)
          throwIfAborted(signal)
          addLog({
            tone: 'ok',
            title: copy.directCommand,
            detail: [buildActionPreview(action), result].filter(Boolean).join('\n'),
          })
          await refreshDisplayedSnapshot()
          success = !signal.aborted
        } finally {
          if (finish) await finish(success)
        }
      })
    },
    [addLog, backend, beforeDirectAction, copy, invalidateInteractiveFrame, refreshDisplayedSnapshot, runConnectedTask],
  )

  const runScreenshotAction = useCallback(
    (action: AgentAction) => {
      if (!screenshot || !displayedScreenshot || liveScreenshotRef.current !== screenshot) return
      void runDirectAction(mapActionCoordinates(action, displayedScreenshot.screen, screenshot.screen))
    },
    [displayedScreenshot, runDirectAction, screenshot],
  )

  const launchInstalledApp = useCallback(
    (app: InstalledApp) => {
      void runDirectAction({
        action: 'launch',
        app: getInstalledAppDisplayName(app),
        packageName: app.packageName,
      })
    },
    [runDirectAction],
  )

  const confirmSensitiveAction = useCallback(
    (message: string, action: AgentAction) => {
      if (unrestrictedMode || !confirmSensitiveActions) {
        return true
      }

      return confirmSensitiveActionRequest(message, action)
    },
    [confirmSensitiveActionRequest, confirmSensitiveActions, unrestrictedMode],
  )

  return {
    activeBackend: backend,
    taskDeviceKey: connection?.phone.key,
    findTaskPhone: (key?: string) => key ? available.find(phone => phone.key === key)?.id : undefined,
    connectionSignal: connection?.controller.signal,
    devices: {
      activeId: connection?.phone.id,
      available: available.map(({ id, info, key }) => ({ id, name: info.name, serial: key.startsWith('connection:') ? '' : info.serial, shortId: key.slice(-6) })),
      busy: Boolean(busyTask),
      error: deviceError,
      addDevice,
      selectDevice,
      removeDevice,
      retryCapture: frameStale ? captureScreen : undefined,
    },
    actions: {
      onActionSettleMsChange: setActionSettleMs,
      onCaptureScreen: captureScreen,
      onConfirmSensitiveActionsChange: setConfirmSensitiveActions,
      onConfigureAdbKeyboard: configureAdbKeyboard,
      onConnectDevice: connectDevice,
      onDisconnectDevice: disconnectDevice,
      onDoubleTapIntervalMsChange: setDoubleTapIntervalMs,
      onKeyboardStepMsChange: setKeyboardStepMs,
      onLaunchInstalledApp: launchInstalledApp,
      onPreferAdbKeyboardChange: setPreferAdbKeyboard,
      onRunDirectAction: runDirectAction,
      onRunDoctor: runDoctor,
      onSafetyStrictnessChange: setSafetyStrictness,
      onUnrestrictedModeChange: setUnrestrictedMode,
    },
    applyDeviceSnapshot,
    applySessionDeviceState,
    confirmSensitiveAction,
    connected,
    currentApp,
    displayedScreenshot,
    frameStale,
    invalidateInteractiveFrame,
    options: {
      actionSettleMs,
      confirmSensitiveActions,
      doubleTapIntervalMs,
      keyboardStepMs,
      preferAdbKeyboard,
      safetyStrictness,
      unrestrictedMode,
    },
    refreshDisplayedSnapshot,
    runScreenshotAction,
    screenshot,
    state: {
      busyTask,
      connected,
      currentApp,
      deviceInfo,
      deviceState,
      doctorResults,
      installedApps,
    },
  }
}

type UsbEventTarget = {
  addEventListener(type: 'disconnect', listener: (event: unknown) => void): void
  removeEventListener(type: 'disconnect', listener: (event: unknown) => void): void
}

function getNavigatorUsb(): UsbEventTarget | null {
  if (typeof navigator === 'undefined') {
    return null
  }
  const usb = (navigator as { usb?: Partial<UsbEventTarget> }).usb
  if (
    !usb ||
    typeof usb.addEventListener !== 'function' ||
    typeof usb.removeEventListener !== 'function'
  ) {
    return null
  }
  return usb as UsbEventTarget
}

function readUsbDisconnectTarget(event: unknown): { serial: string | null; device: unknown } {
  if (typeof event !== 'object' || event === null) {
    return { serial: null, device: null }
  }
  const device = (event as { device?: { serialNumber?: unknown } }).device
  if (!device) {
    return { serial: null, device: null }
  }
  const serial = typeof device.serialNumber === 'string' ? device.serialNumber.trim() || null : null
  return { serial, device }
}
