import type {
  DeviceBackend,
  DeviceInfo,
  DeviceScreenshot,
  DeviceScreenshotOptions,
  DeviceState,
  DeviceTimingConfig,
  ExecuteActionOptions,
  InstalledApp,
} from './deviceTypes'

type WebAdbBackendModule = typeof import('./webAdbBackend')
type WebAdbBackendInstance = InstanceType<WebAdbBackendModule['WebAdbDeviceBackend']>

export class LazyWebAdbDeviceBackend implements DeviceBackend {
  #backend: WebAdbBackendInstance | null = null
  #backendPromise: Promise<WebAdbBackendInstance> | null = null
  #connectAttempt: Promise<unknown> | null = null
  #preferAdbKeyboard = false
  #timingConfig: DeviceTimingConfig | null = null

  get disconnected() {
    return this.#backend?.disconnected
  }

  get usbDevice() {
    return this.#backend?.usbDevice ?? null
  }

  async connect(excludedSerials?: ReadonlySet<string>): Promise<DeviceInfo> {
    const attempt = this.#loadBackend().then((backend) => backend.connect(excludedSerials))
    this.#connectAttempt = attempt
    try {
      return await attempt
    } finally {
      if (this.#connectAttempt === attempt) {
        this.#connectAttempt = null
      }
    }
  }

  async disconnect(): Promise<void> {
    if (!this.#backend && !this.#backendPromise) {
      return
    }
    // A disconnect that arrives while the USB picker is still open must still
    // close the phone the user is about to pick. Otherwise the connection
    // would appear after the caller already asked to let go of it.
    const pendingConnect = this.#connectAttempt
    if (pendingConnect) {
      await pendingConnect.catch(() => undefined)
    }
    const backend = await this.#loadBackend()
    await backend.disconnect()
  }

  async screenshot(options?: DeviceScreenshotOptions): Promise<DeviceScreenshot> {
    return this.#loadBackend().then((backend) => backend.screenshot(options))
  }

  async getCurrentApp(): Promise<string> {
    return this.#loadBackend().then((backend) => backend.getCurrentApp())
  }

  async getDeviceState(): Promise<DeviceState> {
    return this.#loadBackend().then((backend) => backend.getDeviceState())
  }

  async getScreenTree() {
    return this.#loadBackend().then((backend) => backend.getScreenTree())
  }

  async getInputMethods(): Promise<string> {
    return this.#loadBackend().then((backend) => backend.getInputMethods())
  }

  async getInstalledApps(): Promise<InstalledApp[]> {
    return this.#loadBackend().then((backend) => backend.getInstalledApps())
  }

  async installAdbKeyboard(apkBytes: Uint8Array, signal?: AbortSignal): Promise<string> {
    return this.#loadBackend().then((backend) => backend.installAdbKeyboard(apkBytes, signal))
  }

  async enableAdbKeyboard(): Promise<string> {
    return this.#loadBackend().then((backend) => backend.enableAdbKeyboard())
  }

  async startScreenBlackout(): Promise<string> {
    return this.#loadBackend().then((backend) => backend.startScreenBlackout())
  }

  async stopScreenBlackout(): Promise<string> {
    return this.#loadBackend().then((backend) => backend.stopScreenBlackout())
  }

  async execute(action: Parameters<DeviceBackend['execute']>[0], options?: ExecuteActionOptions) {
    return this.#loadBackend().then((backend) =>
      options === undefined ? backend.execute(action) : backend.execute(action, options),
    )
  }

  setPreferAdbKeyboard(value: boolean) {
    this.#preferAdbKeyboard = value
    this.#backend?.setPreferAdbKeyboard(value)
  }

  setTimingConfig(value: DeviceTimingConfig) {
    this.#timingConfig = value
    this.#backend?.setTimingConfig(value)
  }

  async #loadBackend() {
    if (this.#backend) {
      return this.#backend
    }

    if (!this.#backendPromise) {
      this.#backendPromise = import('./webAdbBackend').then(({ WebAdbDeviceBackend }) => {
        const backend = new WebAdbDeviceBackend()
        backend.setPreferAdbKeyboard(this.#preferAdbKeyboard)
        if (this.#timingConfig) {
          backend.setTimingConfig(this.#timingConfig)
        }
        this.#backend = backend
        return backend
      }).catch((caught: unknown) => {
        // A dropped network request must not poison this tab forever: the
        // next tap retries the download instead of reusing the rejection.
        this.#backendPromise = null
        throw caught
      })
    }

    return this.#backendPromise
  }
}
