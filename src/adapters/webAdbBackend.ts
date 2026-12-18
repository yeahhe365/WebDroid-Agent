import { Adb, AdbDaemonTransport } from '@yume-chan/adb'
import AdbWebCredentialStore from '@yume-chan/adb-credential-web'
import { AdbDaemonWebUsbDevice, AdbDaemonWebUsbDeviceManager } from '@yume-chan/adb-daemon-webusb'
import { ReadableStream } from '@yume-chan/stream-extra'
import type { AgentAction } from '../lib/actionTypes'
import { delayWithAbort, isAbortError, throwIfAborted, withAbort } from '../lib/abortSignal'
import { isStableDeviceSerial } from '../lib/deviceIdentity'
import { captureLuminanceGrid, waitForSettle } from '../lib/screenSettle'
import {
  ADB_KEYBOARD_REMOTE_APK_PATH,
  assertAdbKeyboardApk,
  encodeAdbKeyboardText,
  findAdbKeyboardIme,
  isAndroidInputTextSafe,
} from './adbKeyboard'
import {
  bytesToDataUrl,
  parseDeviceStateFromDumpsys,
  parsePngSize,
} from './deviceParsers'
import {
  DEFAULT_DEVICE_OPERATION_TIMEOUT_MS,
  delay,
  retryDeviceOperation,
  withTimeout,
  writeDeviceOnce,
} from './deviceRetry'
import { DEFAULT_DEVICE_TIMING } from './deviceTiming'
import {
  DeviceBackendError,
  type DeviceCommandStep,
  type DeviceBackend,
  type DeviceInfo,
  type DeviceScreenshot,
  type DeviceScreenshotOptions,
  type DeviceState,
  type DeviceTimingConfig,
  type ExecuteActionOptions,
  INPUT_METHOD_RESTORE_WARNING,
  type InstalledApp,
  toReportableDeviceCommand,
} from './deviceTypes'
import { buildInputCommandSequence, buildSetClipboardCommand } from './inputCommands'
import { canCheckTextInput, prepareInputCheck } from './inputVerification'
import { parseInstalledAppsFromPackageOutput } from './installedApps'
import { assertSensitiveActionConfirmed } from './sensitiveActions'
import { preprocessScreenshotForModel } from './screenshotPreprocess'
import {
  buildDeleteScreenBrightnessCommand,
  buildDeleteScreenBrightnessModeCommand,
  buildReadScreenBrightnessCommand,
  buildReadScreenBrightnessModeCommand,
  buildSetScreenBrightnessCommand,
  buildSetScreenBrightnessModeCommand,
  normalizeScreenSetting,
  SCREEN_BRIGHTNESS_BLACKOUT_VALUE,
  SCREEN_BRIGHTNESS_MODE_MANUAL_VALUE,
  type ScreenBlackoutRestoreSettings,
} from './screenBlackoutCommands'
import {
  buildEnableStayAwakeCommand,
  buildReadStayAwakeSettingCommand,
  buildRestoreStayAwakeSettingCommand,
  buildWakeDeviceCommand,
  normalizeStayAwakeSetting,
} from './stayAwakeCommands'
import {
  buildDumpScreenTreeCommand,
  buildReadScreenTreeCommand,
  buildRemoveScreenTreeCommand,
  parseUiAutomatorDumpXml,
} from './uiAutomator'

const ADB_KEYBOARD_MISSING_ERROR = [
  'Clearing text, Chinese text, or complex text requires ADB Keyboard or AutoGLM Keyboard.',
  'Install and enable it on the device, then try again.',
].join(' ')

const DEVICE_READ_RECOVER_AFTER_ATTEMPT = 2

/** The package list changes rarely; a short cache keeps captures fast without hiding new installs. */
const INSTALLED_APPS_TTL_MS = 30_000
/** Pushing and installing an APK is slower than an ordinary command, but must still be bounded. */
const ADB_KEYBOARD_INSTALL_TIMEOUT_MS = 120_000

type ScreenRestore = Partial<ScreenBlackoutRestoreSettings> & {
  pending?: Promise<string>
  incomplete?: boolean
}

export class WebAdbDeviceBackend implements DeviceBackend {
  #adb: Adb | null = null
  #rawDevice: unknown = null
  #deviceInfo: DeviceInfo | null = null
  #preferAdbKeyboard = false
  #timing: DeviceTimingConfig = DEFAULT_DEVICE_TIMING
  #installedApps: InstalledApp[] | null = null
  #installedAppsFetchedAt = 0
  #stayAwakeRestoreValue: string | null = null
  #screenBlackoutRestoreSettings: ScreenRestore | null = null
  #clipboardText: string | null = null
  #onDeviceCommand: ((argv: readonly string[]) => void) | undefined

  get isConnected() {
    return this.#adb !== null
  }

  get disconnected() {
    return this.#adb?.disconnected
  }

  get deviceInfo() {
    return this.#deviceInfo
  }

  /** The WebUSB handle behind the current connection, for matching unplug events. */
  get usbDevice(): unknown {
    return this.#rawDevice
  }

  async connect(excludedSerials?: ReadonlySet<string>): Promise<DeviceInfo> {
    if (this.#adb) {
      await this.disconnect()
    }

    this.#installedApps = null
    this.#clipboardText = null
    const manager = AdbDaemonWebUsbDeviceManager.BROWSER
    if (!manager) {
      throw new DeviceBackendError(
        'WebUSB is not available in this browser.',
        'io',
        'webusb-unavailable',
      )
    }

    const device = await manager.requestDevice()
    if (!device) {
      throw new DeviceBackendError(
        'No Android ADB device was selected.',
        'io',
        'no-device-selected',
      )
    }

    // WebADB substitutes a shared vendor/product ID when USB exposes no serial.
    // Keep that fallback for the transport only. It cannot identify a phone.
    const serial = (device.raw ? device.raw.serialNumber ?? '' : device.serial).trim()
    // A second USB open can claim or release the active phone's interface.
    // Placeholder serials are shared by every phone of a model and identify nothing.
    if (isStableDeviceSerial(serial) && excludedSerials?.has(serial)) {
      throw new DeviceBackendError('This device is already connected.', 'io', 'device-already-connected')
    }
    const connection = await device.connect().catch((caught: unknown) => {
      // Another program (for example a desktop `adb` server, Android Studio,
      // scrcpy or another browser tab) has already claimed the ADB interface.
      if (caught instanceof AdbDaemonWebUsbDevice.DeviceBusyError ||
          (caught instanceof Error && /already in use/i.test(caught.message))) {
        throw new DeviceBackendError('The device is already in use by another program', 'io', 'device-busy')
      }
      throw new DeviceBackendError(
        `Could not open the USB connection: ${caught instanceof Error ? caught.message : String(caught)}`,
        'io',
        'usb-open-failed',
      )
    })
    let transport: AdbDaemonTransport
    try {
      transport = await AdbDaemonTransport.authenticate({
        serial: device.serial,
        connection,
        credentialStore: new AdbWebCredentialStore('webdroid-agent'),
      })
    } catch (caught) {
      // Authentication fails when the user declines the on-device prompt.
      // Release the USB connection instead of leaving the interface open.
      await closeUsbConnection(connection)
      throw caught instanceof DeviceBackendError
        ? caught
        : new DeviceBackendError(
            `Failed to authorise the ADB connection: ${
              caught instanceof Error ? caught.message : String(caught)
            }`,
            'io',
            'auth-failed',
          )
    }

    const adb = new Adb(transport)
    this.#adb = adb
    this.#rawDevice = device.raw ?? null
    // The transport can fail during initialization, before connect resolves
    // and the controller is able to observe the disconnect event.
    void this.#adb.disconnected.catch(() => undefined)
    this.#deviceInfo = {
      serial,
      name: device.name || transport.banner?.model || 'Android device',
      hardware: {
        vendor: device.raw?.vendorId, model: transport.banner?.model,
        product: transport.banner?.product, device: transport.banner?.device,
      },
    }

    await this.#enableStayAwakeDuringConnection(adb).catch(() => undefined)
    this.#assertCurrentDevice(adb)

    return this.#deviceInfo
  }

  async disconnect() {
    const adb = this.#adb
    if (!adb) return
    // Stop accepting commands immediately. A lost USB transport can reject
    // close(), but it must never remain the current handle after that.
    this.#adb = null
    this.#rawDevice = null
    this.#deviceInfo = null
    this.#installedApps = null
    this.#installedAppsFetchedAt = 0
    this.#clipboardText = null
    // Detach restore data before any await. A new connection can acquire
    // its own settings while this transport is still being cleaned up.
    const screen = this.#screenBlackoutRestoreSettings
    const stayAwake = this.#stayAwakeRestoreValue
    this.#screenBlackoutRestoreSettings = null
    this.#stayAwakeRestoreValue = null
    if (screen) await this.#restoreScreenBlackout(adb, screen).catch(() => undefined)
    if (stayAwake !== null) {
      await writeDeviceOnce(
        () => adb.subprocess.noneProtocol.spawnWaitText(buildRestoreStayAwakeSettingCommand(stayAwake)),
        'Stay-awake setting restore',
      ).catch(() => undefined)
    }
    await adb.close()
  }

  // Bind the entire read, including retries and recovery, to the original
  // transport. A delayed read must never run against a reconnected phone.
  async #readDevice<T>(
    label: string,
    read: (adb: Adb) => Promise<T>,
    options: { maxAttempts?: number; recoverAfterAttempt?: number } = {},
  ) {
    const adb = this.#requireAdb()
    const assertCurrent = () => {
      if (adb !== this.#adb) {
        throw new DeviceBackendError('Device disconnected.', 'io', 'device-not-connected')
      }
    }
    const result = await retryDeviceOperation(async () => {
      assertCurrent()
      return read(adb)
    }, {
      label,
      recoverAfterAttempt: DEVICE_READ_RECOVER_AFTER_ATTEMPT,
      ...options,
      recover: () => this.#recoverDeviceRead(adb),
      shouldRetry: () => adb === this.#adb,
    })
    assertCurrent()
    return result
  }

  async screenshot(options?: DeviceScreenshotOptions): Promise<DeviceScreenshot> {
    return this.#readDevice('screenshot', (adb) => this.#readScreenshot(adb, options))
  }

  async getCurrentApp(): Promise<string> {
    return (await this.getDeviceState()).app
  }

  async getDeviceState(): Promise<DeviceState> {
    return this.#readDevice('device state', (adb) => this.#readDeviceState(adb))
  }

  async getScreenTree() {
    return this.#readDevice('screen tree', (adb) => this.#readScreenTree(adb), {
      maxAttempts: 2,
      recoverAfterAttempt: 1,
    })
  }

  async getInputMethods(): Promise<string> {
    return this.#readDevice('input methods', (adb) =>
      adb.subprocess.noneProtocol.spawnWaitText(['ime', 'list', '-s']),
    )
  }

  async getInstalledApps(): Promise<InstalledApp[]> {
    if (this.#installedApps && Date.now() - this.#installedAppsFetchedAt < INSTALLED_APPS_TTL_MS) {
      return this.#installedApps
    }
    const adb = this.#requireAdb()
    const apps = await this.#readDevice('installed apps', (adb) => this.#readInstalledApps(adb))
    if (adb === this.#adb) {
      this.#installedApps = apps
      this.#installedAppsFetchedAt = Date.now()
    }
    return apps
  }

  async #readScreenshot(adb: Adb, options?: DeviceScreenshotOptions): Promise<DeviceScreenshot> {
    const bytes = await adb.subprocess.noneProtocol.spawnWait(['screencap', '-p'])
    const screen = parsePngSize(bytes)
    let modelScreenshot:
      | { modelDataUrl: string; modelScreen: typeof screen; modelGridDivisions?: number }
      | undefined
    const imageUrl = createImageObjectUrl(bytes)

    try {
      modelScreenshot = await preprocessScreenshotForModel({
        dataUrl: imageUrl,
        screen,
        coordinateMode: options?.coordinateMode,
      })
    } catch {
      const dataUrl = bytesToDataUrl(bytes)
      modelScreenshot = { modelDataUrl: dataUrl, modelScreen: screen }
    } finally {
      revokeImageObjectUrl(imageUrl)
    }

    return {
      dataUrl: modelScreenshot.modelDataUrl,
      screen,
      modelScreen: modelScreenshot.modelScreen,
      modelGridDivisions: modelScreenshot.modelGridDivisions,
    }
  }

  async #readDeviceState(adb: Adb): Promise<DeviceState> {
    const [windowOutput, keyboard] = await Promise.all([
      adb.subprocess.noneProtocol.spawnWaitText(['dumpsys', 'window']),
      this.#getCurrentInputMethod().catch(() => undefined),
    ])
    return {
      ...parseDeviceStateFromDumpsys(windowOutput),
      ...(keyboard ? { keyboard } : {}),
    }
  }

  async #readScreenTree(adb: Adb) {
    // A timed-out dump can complete after another read or reconnect. Never
    // read or delete another attempt's snapshot when input is being checked.
    const path = `/sdcard/webdroid-window-${crypto.randomUUID()}.xml`
    try {
      await adb.subprocess.noneProtocol.spawnWaitText(buildDumpScreenTreeCommand(path))
      this.#assertCurrentDevice(adb)
      const xml = await adb.subprocess.noneProtocol.spawnWaitText(buildReadScreenTreeCommand(path))
      return parseUiAutomatorDumpXml(xml)
    } finally {
      await adb.subprocess.noneProtocol.spawnWaitText(buildRemoveScreenTreeCommand(path)).catch(() => undefined)
    }
  }

  async #recoverDeviceRead(adb: Adb) {
    await delay(150)
    if (adb !== this.#adb) return
    await withTimeout(
      () => adb.subprocess.noneProtocol.spawnWaitText(['echo', 'webdroid-device-read-recovery']),
      DEFAULT_DEVICE_OPERATION_TIMEOUT_MS,
      'device read recovery',
    )
  }

  async #enableStayAwakeDuringConnection(adb: Adb) {
    const originalValue = normalizeStayAwakeSetting(await withTimeout(
      () => adb.subprocess.noneProtocol.spawnWaitText(buildReadStayAwakeSettingCommand()),
      DEFAULT_DEVICE_OPERATION_TIMEOUT_MS,
      'Stay-awake setting read',
    ))
    if (originalValue === null || this.#adb !== adb) return
    // The device may apply the new setting even if its receipt is lost.
    this.#stayAwakeRestoreValue = originalValue
    await writeDeviceOnce(() => adb.subprocess.noneProtocol.spawnWaitText(buildEnableStayAwakeCommand()), 'Stay-awake setting change')
    if (this.#adb !== adb) return
    await writeDeviceOnce(() => adb.subprocess.noneProtocol.spawnWait(buildWakeDeviceCommand()), 'Wake device').catch(() => undefined)
  }

  async execute(action: AgentAction, options?: ExecuteActionOptions): Promise<string> {
    const previous = this.#onDeviceCommand
    if (options?.onDeviceCommand) {
      this.#onDeviceCommand = options.onDeviceCommand
    }
    try {
      return await this.#executeAction(action, options)
    } finally {
      this.#onDeviceCommand = previous
    }
  }

  async #executeAction(action: AgentAction, options?: ExecuteActionOptions): Promise<string> {
    const signal = options?.signal
    throwIfAborted(signal)

    if (action.action === 'wait') {
      await delayWithAbort(action.ms, signal)
      return `Waited ${action.ms}ms.`
    }

    if (action.action === 'take_over') {
      return action.message
    }

    if (action.action === 'note') {
      return action.message
    }

    if (action.action === 'done') {
      return action.summary || 'Task completed.'
    }

    if (action.action === 'interact') {
      throw new DeviceBackendError(`Manual interaction required: ${action.message}`)
    }

    if (action.action === 'call_api') {
      throw new DeviceBackendError(`Unsupported call_api action: ${action.instruction}`)
    }

    // Capture before confirmation, package lookup, or any asynchronous
    // input operation. The same serial can belong to a fresh connection.
    const adb = this.#adb
    if (action.action === 'set_clipboard') {
      this.#clipboardText = action.text
      const syncResult = await this.#setDeviceClipboard(action.text, signal).catch((caught) => {
        if (isAbortError(caught) || (caught instanceof DeviceBackendError && caught.writeOutcome === 'unknown')) {
          throw caught
        }
        return caught instanceof Error ? caught.message : String(caught)
      })
      return await this.#withActionSettle(
        adb,
        [
          `Stored ${action.text.length} clipboard characters in WebDroid.`,
          syncResult ? `Device clipboard sync: ${syncResult}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
        signal,
      )
    }

    if (action.action === 'paste' && this.#clipboardText) {
      const executed = await this.#inputText(this.#clipboardText, { signal, sensitive: options?.sensitiveInput })
      return await this.#withActionSettle(
        adb,
        [executed, 'Pasted WebDroid clipboard text.'].join('\n'),
        signal,
      )
    }

    if (action.action === 'input_text') {
      const executed = await this.#inputText(action.text, {
        clear: action.clear,
        sensitive: options?.sensitiveInput,
        signal,
      })
      return await this.#withActionSettle(adb, executed, signal)
    }

    await assertSensitiveActionConfirmed(action, options)
    throwIfAborted(signal)
    this.#assertCurrentDevice(adb)

    const installedApps =
      action.action === 'launch' ? await this.getInstalledApps().catch(() => []) : undefined
    throwIfAborted(signal)
    this.#assertCurrentDevice(adb)
    const sequence = buildInputCommandSequence(action, this.#timing, installedApps)
    if (sequence.length === 0) {
      return 'No device command required.'
    }

    const executed: string[] = []
    for (const step of sequence) {
      await this.#executeCommandStep(step, signal)
      executed.push(isWaitStep(step) ? `wait ${step.waitMs}ms` : step.join(' '))
      this.#assertCurrentDevice(adb, true)
    }

    return await this.#withActionSettle(adb, executed.join('\n'), signal)
  }

  async enableAdbKeyboard(): Promise<string> {
    const adb = this.#requireAdb()
    const keyboardIme = await this.#detectAdbKeyboardIme()
    this.#assertCurrentDevice(adb)
    const enable = await writeDeviceOnce(
      () => adb.subprocess.noneProtocol.spawnWaitText(['ime', 'enable', keyboardIme]), 'Keyboard enable',
    )
    this.#assertCurrentDevice(adb, true)
    const set = await writeDeviceOnce(
      () => adb.subprocess.noneProtocol.spawnWaitText(['ime', 'set', keyboardIme]), 'Keyboard selection',
    )
    this.#assertCurrentDevice(adb, true)
    return [enable.trim(), set.trim()].filter(Boolean).join('\n') || `Enabled ${keyboardIme}`
  }

  async installAdbKeyboard(apkBytes: Uint8Array, signal?: AbortSignal): Promise<string> {
    const adb = this.#requireAdb()
    throwIfAborted(signal)
    try {
      await assertAdbKeyboardApk(apkBytes)
    } catch (caught) {
      throw new DeviceBackendError(caught instanceof Error ? caught.message : String(caught))
    }

    this.#assertCurrentDevice(adb)
    const sync = await adb.sync()
    try {
      throwIfAborted(signal)
      this.#assertCurrentDevice(adb)
      await writeDeviceOnce(
        () => sync.write({
          filename: ADB_KEYBOARD_REMOTE_APK_PATH,
          file: bytesToReadableStream(apkBytes),
          permission: 0o644,
        }),
        'ADB Keyboard upload',
        signal,
        ADB_KEYBOARD_INSTALL_TIMEOUT_MS,
      )
    } finally {
      await sync.dispose().catch(() => undefined)
    }

    try {
      throwIfAborted(signal)
      this.#assertCurrentDevice(adb)
      const installOutput = await writeDeviceOnce(
        () => adb.subprocess.noneProtocol.spawnWaitText([
          'pm',
          'install',
          '-r',
          ADB_KEYBOARD_REMOTE_APK_PATH,
        ]),
        'ADB Keyboard install',
        signal,
        ADB_KEYBOARD_INSTALL_TIMEOUT_MS,
      )
      this.#assertCurrentDevice(adb, true)
      this.#installedApps = null
      this.#installedAppsFetchedAt = 0
      return [
        `Pushed ${apkBytes.byteLength} bytes to ${ADB_KEYBOARD_REMOTE_APK_PATH}.`,
        installOutput.trim() || 'pm install completed.',
      ].join('\n')
    } finally {
      await withTimeout(
        () => adb.rm(ADB_KEYBOARD_REMOTE_APK_PATH, { force: true }),
        DEFAULT_DEVICE_OPERATION_TIMEOUT_MS,
        'Remove temporary ADB Keyboard APK',
      ).catch(() => undefined)
    }
  }

  async startScreenBlackout(): Promise<string> {
    const adb = this.#requireAdb()
    if (this.#screenBlackoutRestoreSettings) {
      if (this.#screenBlackoutRestoreSettings.incomplete || this.#screenBlackoutRestoreSettings.pending) {
        throw new DeviceBackendError('Restore the previous screen settings before dimming again.')
      }
      return 'Screen blackout is already active.'
    }

    const [brightness, brightnessMode] = await Promise.all([
      this.#readDevice('screen brightness', (current) =>
        current.subprocess.noneProtocol.spawnWaitText(buildReadScreenBrightnessCommand()),
      ).then(normalizeScreenSetting),
      this.#readDevice('screen brightness mode', (current) =>
        current.subprocess.noneProtocol.spawnWaitText(buildReadScreenBrightnessModeCommand()),
      ).then(normalizeScreenSetting),
    ])

    // A failed read cannot be treated as an absent setting. The latter alone
    // is safe to restore using a settings delete.
    this.#assertCurrentDevice(adb)
    const restore: ScreenRestore = { brightnessMode }
    this.#screenBlackoutRestoreSettings = restore
    try {
      await writeDeviceOnce(() => adb.subprocess.noneProtocol.spawnWaitText(
        buildSetScreenBrightnessModeCommand(SCREEN_BRIGHTNESS_MODE_MANUAL_VALUE),
      ), 'Screen brightness mode change')
      this.#assertCurrentDevice(adb, true)
      restore.brightness = brightness
      await writeDeviceOnce(() => adb.subprocess.noneProtocol.spawnWaitText(
        buildSetScreenBrightnessCommand(SCREEN_BRIGHTNESS_BLACKOUT_VALUE),
      ), 'Screen brightness change')
      this.#assertCurrentDevice(adb, true)
      return 'Screen brightness set to 0 for automatic control.'
    } catch (caught) {
      if (this.#screenBlackoutRestoreSettings === restore) {
        await this.#restoreScreenBlackout(adb, restore).catch(() => undefined)
      }
      throw caught
    }
  }

  async stopScreenBlackout(): Promise<string> {
    const adb = this.#requireAdb()
    const screen = this.#screenBlackoutRestoreSettings
    if (!screen) return 'Screen blackout is not active.'
    return this.#restoreScreenBlackout(adb, screen)
  }

  setPreferAdbKeyboard(value: boolean) {
    this.#preferAdbKeyboard = value
  }

  setTimingConfig(value: DeviceTimingConfig) {
    this.#timing = value
  }

  async #readInstalledApps(adb: Adb): Promise<InstalledApp[]> {
    const output = await adb.subprocess.noneProtocol.spawnWaitText([
      'cmd',
      'package',
      'query-activities',
      '-a',
      'android.intent.action.MAIN',
      '-c',
      'android.intent.category.LAUNCHER',
    ])
    return parseInstalledAppsFromPackageOutput(output)
  }

  async #executeCommandStep(step: DeviceCommandStep, signal?: AbortSignal, sensitive = false) {
    throwIfAborted(signal)
    const reported = toReportableDeviceCommand(step)
    if (!reported) {
      await delayWithAbort((step as { waitMs: number }).waitMs, signal)
      return
    }

    // Record attempted dispatch even without a handle. Text arguments are
    // redacted and this callback never counts as a delivery receipt.
    const current = this.#adb
    if (!sensitive) this.#onDeviceCommand?.(redactDeviceCommand(reported))
    this.#assertCurrentDevice(current)
    const adb = this.#requireAdb()
    await writeDeviceOnce(() => adb.subprocess.noneProtocol.spawnWait(reported), 'Device command', signal)
  }

  async #restoreScreenBlackout(adb: Adb, restore: ScreenRestore) {
    // stop and disconnect can overlap. Share the in-flight work, and retain
    // only failed fields for a later restore on this same connection.
    if (restore.pending) return restore.pending
    restore.pending = this.#restoreScreenSettings(adb, restore)
    try {
      const message = await restore.pending
      if (this.#screenBlackoutRestoreSettings === restore) this.#screenBlackoutRestoreSettings = null
      return message
    } catch (error) {
      restore.incomplete = true
      throw error
    } finally {
      delete restore.pending
    }
  }

  async #restoreScreenSettings(adb: Adb, restore: ScreenRestore) {
    const { brightness, brightnessMode } = restore
    let failure: unknown
    if (brightness !== undefined) {
      const command = brightness === null ? buildDeleteScreenBrightnessCommand() : buildSetScreenBrightnessCommand(brightness)
      try {
        await writeDeviceOnce(() => adb.subprocess.noneProtocol.spawnWaitText(command), 'Screen brightness restore')
        delete restore.brightness
      } catch (error) {
        failure = error
      }
    }
    // Let Android resume auto-brightness even if the level restore failed.
    if (brightnessMode !== undefined) {
      const command = brightnessMode === null ? buildDeleteScreenBrightnessModeCommand() : buildSetScreenBrightnessModeCommand(brightnessMode)
      try {
        await writeDeviceOnce(() => adb.subprocess.noneProtocol.spawnWaitText(command), 'Screen brightness mode restore')
        delete restore.brightnessMode
      } catch (error) {
        failure ??= error
      }
    }
    if (failure) throw failure
    return 'Screen brightness restored.'
  }

  /**
   * Waits for the screen to stop changing instead of always sleeping for the
   * configured delay: a static list settles in one poll, a slow page keeps the
   * budget. A small luminance grid comes directly from the PNG capture, without
   * building a model screenshot or retaining a second full image. When capture
   * fails the old fixed delay is still paid.
   */
  async #withActionSettle(adb: Adb | null, result: string, signal?: AbortSignal) {
    this.#assertCurrentDevice(adb, true)
    const floor = this.#timing.actionSettleMs
    if (floor <= 0) {
      return result
    }

    const outcome = await waitForSettle({
      capture: async (lifetime) => {
        if (!adb || adb !== this.#adb) return null
        const bytes = await adb.subprocess.noneProtocol.spawnWait(['screencap', '-p'])
        if (lifetime.aborted || adb !== this.#adb) return null
        return captureLuminanceGrid(bytes)
      },
      minDelayMs: floor,
      maxWaitMs: floor * 3,
      signal,
    })
    this.#assertCurrentDevice(adb, true)
    const note = outcome.settled
      ? `wait ${outcome.waitedMs}ms (screen settled)`
      : `wait ${outcome.waitedMs}ms`
    return [result, note].filter(Boolean).join('\n')
  }

  async #inputText(
    text: string,
    options: { clear?: boolean; sensitive?: boolean; signal?: AbortSignal } = {},
  ) {
    const { signal, clear = false, sensitive = false } = options
    const adb = this.#requireAdb()
    const verify = canCheckTextInput(text, sensitive)
      ? await withAbort(this.getScreenTree().then((tree) => prepareInputCheck(tree, text, clear), () => null), signal)
      : null
    throwIfAborted(signal)
    this.#assertCurrentDevice(adb)
    let delivery: TextDelivery
    if (clear || this.#preferAdbKeyboard || !isAndroidInputTextSafe(text)) {
      delivery = await this.#inputTextWithAdbKeyboard(adb, text, { clear, signal, sensitive })
    } else {
      const [step] = buildInputCommandSequence({ action: 'input_text', text }, this.#timing)
      delivery = await dispatchText(() => this.#executeCommandStep(step, signal, sensitive))
    }

    throwIfAborted(signal)
    const { missingReceipt, restoreFailed } = delivery
    const warning = restoreFailed ? ` ${INPUT_METHOD_RESTORE_WARNING}` : ''
    if (sensitive && !missingReceipt) return `Input command accepted.${warning}`

    // Never replay an uncertain write. The same unique field must have changed
    // by exactly the expected amount, on the same transport, to confirm it.
    if (verify && adb === this.#adb) {
      const after = await withAbort(this.getScreenTree().catch(() => null), signal)
      throwIfAborted(signal)
      if (after && adb === this.#adb && verify(after)) {
        const receipt = missingReceipt ? 'The input acknowledgement was lost. ' : ''
        return `${receipt}Text was entered and verified in the same focused field.${warning}`
      }
    }
    const status = missingReceipt ? 'The input acknowledgement was lost.' : 'The input command was accepted.'
    throw new DeviceBackendError(
      `${status} The focused field could not be verified. Check the device before trying again.${warning}`,
      missingReceipt?.kind ?? 'io', undefined, 'unknown',
    )
  }

  #assertCurrentDevice(adb: Adb | null, dispatched = false) {
    if (adb !== this.#adb) {
      throw new DeviceBackendError(
        dispatched ? 'Connection changed during the action. Check the original device before repeating it.'
          : 'Connection changed before dispatch. No command was sent.',
        'io', 'device-not-connected', dispatched ? 'unknown' : 'not_sent',
      )
    }
  }

  async #inputTextWithAdbKeyboard(
    adb: Adb,
    text: string,
    options: { clear: boolean; sensitive: boolean; signal?: AbortSignal },
  ): Promise<TextDelivery> {
    const { signal, sensitive } = options
    let keyboardIme: string
    let originalIme: string
    try {
      keyboardIme = await withAbort(this.#detectAdbKeyboardIme(), signal)
      this.#assertCurrentDevice(adb)
      originalIme = await withAbort(this.#getCurrentInputMethod(), signal)
      this.#assertCurrentDevice(adb)
    } catch (caught) {
      if (isAbortError(caught) || (caught instanceof DeviceBackendError && caught.writeOutcome)) throw caught
      const error = caught instanceof DeviceBackendError ? caught : undefined
      throw new DeviceBackendError(
        'Could not check the Android input method. No text was sent.',
        error?.kind, error?.code, 'not_sent',
      )
    }
    let selectionAttempted = false
    let inputError: unknown
    let delivery: TextDelivery = {}
    try {
      await this.#executeAuxiliaryCommand(['ime', 'enable', keyboardIme], signal, sensitive)
      this.#assertCurrentDevice(adb, true)
      selectionAttempted = true
      await this.#executeAuxiliaryCommand(['ime', 'set', keyboardIme], signal, sensitive)
      await delayWithAbort(this.#timing.keyboardStepMs, signal)
      if (options.clear) {
        this.#assertCurrentDevice(adb, true)
        await this.#executeCommandStep(['am', 'broadcast', '-a', 'ADB_CLEAR_TEXT'], signal, sensitive)
        await delayWithAbort(this.#timing.keyboardStepMs, signal)
      }
      this.#assertCurrentDevice(adb, true)
      delivery = await dispatchText(() => this.#sendAdbKeyboardText(text, signal, sensitive))
      await delayWithAbort(this.#timing.keyboardStepMs, signal)
    } catch (caught) {
      inputError = caught
    } finally {
      // Restore even after cancellation, on the original device only. Cleanup
      // can fail independently of delivery and must never trigger a paste.
      if (selectionAttempted && originalIme !== keyboardIme) {
        if (!originalIme || originalIme === 'null' || adb !== this.#adb) {
          delivery.restoreFailed = true
        } else {
          try {
            await this.#executeAuxiliaryCommand(['ime', 'set', originalIme], undefined, sensitive)
          } catch {
            delivery.restoreFailed = true
          }
        }
      }
    }
    if (inputError) {
      if (delivery.restoreFailed && inputError instanceof DeviceBackendError) {
        throw new DeviceBackendError(
          `${inputError.message} ${INPUT_METHOD_RESTORE_WARNING}`,
          inputError.kind, inputError.code, inputError.writeOutcome,
        )
      }
      throw inputError
    }
    return delivery
  }

  async #executeAuxiliaryCommand(
    argv: readonly string[], signal?: AbortSignal, sensitive = false,
  ) {
    const adb = this.#requireAdb()
    if (!sensitive) this.#onDeviceCommand?.(redactDeviceCommand(argv))
    await writeDeviceOnce(
      () => adb.subprocess.noneProtocol.spawnWaitText([...argv]),
      'Android input method command', signal,
    )
  }

  async #setDeviceClipboard(text: string, signal?: AbortSignal) {
    const adb = this.#requireAdb()
    await writeDeviceOnce(
      () => adb.subprocess.noneProtocol.spawnWaitText([...buildSetClipboardCommand(text)]),
      'Device clipboard write', signal,
    )
    return 'cmd clipboard set completed.'
  }

  async #sendAdbKeyboardText(text: string, signal?: AbortSignal, sensitive = false) {
    const command = [
      'am',
      'broadcast',
      '-a',
      'ADB_INPUT_B64',
      '--es',
      'msg',
      encodeAdbKeyboardText(text),
    ]
    const adb = this.#requireAdb()
    if (!sensitive) this.#onDeviceCommand?.(['am', 'broadcast', '-a', 'ADB_INPUT_B64', '<redacted>'])
    await writeDeviceOnce(() => adb.subprocess.noneProtocol.spawnWait(command), 'Text input', signal)
  }

  async #detectAdbKeyboardIme() {
    const imeList = await this.getInputMethods()
    const keyboardIme = findAdbKeyboardIme(imeList)
    if (!keyboardIme) {
      throw new DeviceBackendError(ADB_KEYBOARD_MISSING_ERROR, 'io', undefined, 'not_sent')
    }
    return keyboardIme
  }

  async #getCurrentInputMethod() {
    const result = await this.#readDevice('current input method', (adb) =>
      adb.subprocess.noneProtocol.spawnWaitText([
        'settings', 'get', 'secure', 'default_input_method',
      ]),
    )
    return result.trim()
  }

  #requireAdb() {
    if (!this.#adb) {
      throw new DeviceBackendError(
        'Connect an Android device first.', 'io', 'device-not-connected', 'not_sent',
      )
    }

    return this.#adb
  }
}

function redactDeviceCommand(argv: readonly string[]): readonly string[] {
  if (argv[0] === 'input' && argv[1] === 'text') return ['input', 'text', '<redacted>']
  if (argv[0] === 'cmd' && argv[1] === 'clipboard') return ['cmd', 'clipboard', 'set', '<redacted>']
  if (argv[0] === 'am' && argv[1] === 'broadcast' && argv.includes('ADB_INPUT_B64')) {
    return ['am', 'broadcast', '-a', 'ADB_INPUT_B64', '<redacted>']
  }
  return argv
}

type TextDelivery = {
  missingReceipt?: DeviceBackendError
  restoreFailed?: boolean
}

// Only the final text command can be confirmed by reading the field. A failed
// setup command or a definitely unsent write must never take this path.
async function dispatchText(send: () => Promise<void>): Promise<TextDelivery> {
  try {
    await send()
    return {}
  } catch (caught) {
    if (caught instanceof DeviceBackendError && caught.writeOutcome === 'unknown') {
      return { missingReceipt: caught }
    }
    throw caught
  }
}

function isWaitStep(step: DeviceCommandStep): step is { waitMs: number } {
  return !Array.isArray(step)
}

function bytesToReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

function createImageObjectUrl(bytes: Uint8Array) {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return bytesToDataUrl(bytes)
  }
  const blobBytes = new Uint8Array(bytes)
  return URL.createObjectURL(new Blob([blobBytes], { type: 'image/png' }))
}

function revokeImageObjectUrl(value: string) {
  if (!value.startsWith('blob:') || typeof URL === 'undefined') {
    return
  }
  URL.revokeObjectURL(value)
}

/**
 * Cancelling the readable stream performs the library's USB cleanup (interface
 * release + device close); aborting the writable is a best-effort backstop.
 */
async function closeUsbConnection(connection: {
  readable: ReadableStream<unknown>
  writable: WritableStream<unknown>
}): Promise<void> {
  try {
    await connection.readable.cancel()
  } catch {
    // Best effort: the connection may already be gone.
  }
  try {
    await connection.writable.abort()
  } catch {
    // Best effort: the connection may already be gone.
  }
}
