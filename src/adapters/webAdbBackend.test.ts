import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADB_KEYBOARD_IME } from './adbKeyboard'
import { DeviceBackendError, INPUT_METHOD_RESTORE_WARNING } from './deviceTypes'
import { parseUiAutomatorDumpXml } from './uiAutomator'
import { WebAdbDeviceBackend } from './webAdbBackend'

const mock = vi.hoisted(() => {
  class DeviceBusyError extends Error {
    constructor() {
      super('The device is already in use by another program')
    }
  }
  return { requestDevice: vi.fn(), authenticate: vi.fn(), DeviceBusyError }
})
vi.mock('@yume-chan/adb-daemon-webusb', () => ({
  AdbDaemonWebUsbDevice: { DeviceBusyError: mock.DeviceBusyError },
  AdbDaemonWebUsbDeviceManager: { BROWSER: { requestDevice: mock.requestDevice } },
}))
vi.mock('@yume-chan/adb-credential-web', () => ({ default: class {} }))
vi.mock('@yume-chan/adb', () => ({
  AdbDaemonTransport: { authenticate: mock.authenticate },
  Adb: vi.fn(function (transport) { return transport }),
}))

async function connect(backend: WebAdbDeviceBackend, serial: string, initial?: (argv: readonly string[]) => Promise<string>) {
  const spawnWaitText = vi.fn<(argv: readonly string[]) => Promise<string>>().mockResolvedValue('')
  if (initial) spawnWaitText.mockImplementation(initial)
  const spawnWait = vi.fn<(argv: readonly string[]) => Promise<Uint8Array>>().mockResolvedValue(new Uint8Array())
  const close = vi.fn(async () => {})
  const disconnected = new Promise<void>(() => {})
  mock.requestDevice.mockResolvedValueOnce({ serial, name: 'Phone', connect: async () => ({}) })
  mock.authenticate.mockResolvedValueOnce({
    close,
    disconnected,
    subprocess: { noneProtocol: { spawnWaitText, spawnWait } },
  })
  await backend.connect()
  spawnWaitText.mockClear()
  return { spawnWaitText, spawnWait, close, disconnected }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WebADB connection isolation', () => {
  it.each([undefined, '', '   '])('keeps the WebADB fallback out of the device identity for raw USB serial %j', async serialNumber => {
    const serial = '18d1x4ee7'
    mock.requestDevice.mockResolvedValueOnce({ serial, raw: { serialNumber }, name: 'Phone', connect: async () => ({}) })
    mock.authenticate.mockResolvedValueOnce({
      disconnected: new Promise<void>(() => {}),
      subprocess: { noneProtocol: { spawnWaitText: vi.fn().mockResolvedValue('') } },
    })
    const backend = new WebAdbDeviceBackend()
    await expect(backend.connect(new Set([serial]))).resolves.toMatchObject({ serial: '' })
    expect(backend.deviceInfo?.serial).toBe('')
    expect(mock.authenticate).toHaveBeenLastCalledWith(expect.objectContaining({ serial }))
  })

  it('checks the normalized USB identity before opening transport', async () => {
    const open = vi.fn()
    mock.requestDevice.mockResolvedValueOnce({ serial: '  ABC  ', raw: { serialNumber: '  ABC  ' }, name: 'Phone', connect: open })
    await expect(new WebAdbDeviceBackend().connect(new Set(['ABC'])))
      .rejects.toMatchObject({ code: 'device-already-connected' })
    expect(open).not.toHaveBeenCalled()
  })

  it('rejects an already connected serial before opening USB or authorizing again', async () => {
    const open = vi.fn()
    const previousCalls = mock.authenticate.mock.calls.length
    mock.requestDevice.mockResolvedValueOnce({ serial: 'in-use', name: 'Phone', connect: open })
    await expect(new WebAdbDeviceBackend().connect(new Set(['in-use'])))
      .rejects.toMatchObject({ code: 'device-already-connected' })
    expect(open).not.toHaveBeenCalled()
    expect(mock.authenticate).toHaveBeenCalledTimes(previousCalls)
  })

  it('reports when another program already holds the USB interface', async () => {
    mock.requestDevice.mockResolvedValueOnce({
      serial: 'busy-phone',
      name: 'Phone',
      connect: async () => { throw new mock.DeviceBusyError() },
    })
    await expect(new WebAdbDeviceBackend().connect())
      .rejects.toMatchObject({ code: 'device-busy' })
  })

  it('recognises a plain "already in use" message from a desktop adb server', async () => {
    mock.requestDevice.mockResolvedValueOnce({
      serial: 'busy-phone',
      name: 'Phone',
      connect: async () => { throw new Error('The interface is already in use by another process') },
    })
    await expect(new WebAdbDeviceBackend().connect())
      .rejects.toMatchObject({ code: 'device-busy' })
  })

  it('does not report an unrelated USB open failure as a busy device', async () => {
    mock.requestDevice.mockResolvedValueOnce({
      serial: 'broken-phone',
      name: 'Phone',
      connect: async () => { throw new Error('Access denied') },
    })
    const caught = await new WebAdbDeviceBackend().connect().catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(DeviceBackendError)
    expect(caught).toMatchObject({ code: 'usb-open-failed' })
  })

  it('tags a rejected ADB authorization so the UI can explain it', async () => {
    mock.requestDevice.mockResolvedValueOnce({
      serial: 'auth-phone',
      name: 'Phone',
      connect: async () => ({
        readable: { cancel: async () => {} },
        writable: { abort: async () => {} },
      }),
    })
    mock.authenticate.mockRejectedValueOnce(new Error('User rejected the key'))
    const caught = await new WebAdbDeviceBackend().connect().catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(DeviceBackendError)
    expect(caught).toMatchObject({ code: 'auth-failed' })
  })

  it('does not treat two phones without a serial as the same device', async () => {
    mock.requestDevice.mockResolvedValueOnce({
      serial: '',
      raw: { serialNumber: '' },
      name: 'Phone',
      connect: async () => ({}),
    })
    mock.authenticate.mockResolvedValueOnce({
      close: async () => {},
      disconnected: new Promise<void>(() => {}),
      subprocess: {
        noneProtocol: {
          spawnWaitText: vi.fn().mockResolvedValue(''),
          spawnWait: vi.fn().mockResolvedValue(new Uint8Array()),
        },
      },
    })
    await expect(new WebAdbDeviceBackend().connect(new Set(['']))).resolves.toMatchObject({ serial: '' })
  })

  it('does not inspect the next phone while settling an acknowledged input', async () => {
    const { backend, spawnWait } = await inputBackend()
    let next: Awaited<ReturnType<typeof connect>> | undefined
    spawnWait.mockImplementationOnce(async () => {
      next = await connect(backend, 'next')
      return new Uint8Array()
    })
    backend.setTimingConfig({ actionSettleMs: 10, doubleTapIntervalMs: 10, keyboardStepMs: 0 })
    await expect(backend.execute({ action: 'input_text', text: 'value' }, { sensitiveInput: true }))
      .rejects.toMatchObject({ writeOutcome: 'unknown' })
    expect(next?.spawnWait).not.toHaveBeenCalled()
    expect(next?.spawnWaitText).not.toHaveBeenCalled()
  })

  it('keeps a late tree dump from overwriting or deleting a newer attempt', async () => {
    const backend = new WebAdbDeviceBackend()
    const { spawnWaitText } = await connect(backend, 'test')
    let finish!: (output: string) => void
    spawnWaitText.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const pending = backend.getScreenTree()
    await backend.getScreenTree()
    finish('')
    await pending
    const calls = spawnWaitText.mock.calls.map(([command]) => command)
    const oldPath = calls[0].at(-1)
    const nextPath = calls[1].at(-1)
    expect(oldPath).not.toBe(nextPath)
    expect(calls.slice(2)).toEqual([
      ['cat', nextPath], ['rm', '-f', nextPath], ['cat', oldPath], ['rm', '-f', oldPath],
    ])
  })

  it('stops a double tap between taps when the transport changes and flags partial delivery', async () => {
    vi.useFakeTimers()
    const backend = new WebAdbDeviceBackend()
    backend.setTimingConfig({ actionSettleMs: 0, doubleTapIntervalMs: 100, keyboardStepMs: 0 })
    const old = await connect(backend, 'old')
    const outcome = backend.execute({ action: 'double_tap', x: 4, y: 7 }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10)
    expect(old.spawnWait).toHaveBeenCalledExactlyOnceWith(['input', 'tap', '4', '7'])
    await backend.disconnect()
    const next = await connect(backend, 'next')
    await vi.advanceTimersByTimeAsync(100)
    const error = await outcome
    expect(error).toBeInstanceOf(DeviceBackendError)
    expect(error).toMatchObject({ writeOutcome: 'unknown' })
    expect(old.spawnWait).toHaveBeenCalledOnce()
    expect(next.spawnWait).not.toHaveBeenCalled()
    expect(next.spawnWaitText).not.toHaveBeenCalled()
  })

  it('does not carry a pending tap approval over a reconnect with the same serial', async () => {
    const backend = new WebAdbDeviceBackend()
    backend.setTimingConfig({ actionSettleMs: 0, doubleTapIntervalMs: 0, keyboardStepMs: 0 })
    const old = await connect(backend, 'same')
    let approve!: (confirmed: boolean) => void
    const pending = backend.execute({ action: 'tap', x: 4, y: 7, risk: 'sensitive' }, {
      confirmSensitiveAction: () => new Promise<boolean>((resolve) => { approve = resolve }),
    })
    await backend.disconnect()
    const next = await connect(backend, 'same')
    approve(true)
    await expect(pending).rejects.toBeInstanceOf(DeviceBackendError)
    await expect(pending).rejects.toMatchObject({ writeOutcome: 'not_sent' })
    expect(old.spawnWait).not.toHaveBeenCalled()
    expect(next.spawnWait).not.toHaveBeenCalled()
    expect(next.spawnWaitText).not.toHaveBeenCalled()
  })

  it('does not launch a fallback package on another phone after an interrupted app lookup', async () => {
    vi.useFakeTimers()
    const backend = new WebAdbDeviceBackend()
    backend.setTimingConfig({ actionSettleMs: 0, doubleTapIntervalMs: 0, keyboardStepMs: 0 })
    const old = await connect(backend, 'old')
    let finish!: (output: string) => void
    old.spawnWaitText.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const pending = backend.execute({ action: 'launch', app: 'settings' })
    await vi.advanceTimersByTimeAsync(0)
    expect(old.spawnWaitText).toHaveBeenCalledWith(expect.arrayContaining(['query-activities']))
    await backend.disconnect()
    const next = await connect(backend, 'next')
    finish('package:old.app')
    await expect(pending).rejects.toBeInstanceOf(DeviceBackendError)
    await expect(pending).rejects.toMatchObject({ writeOutcome: 'not_sent' })
    expect(old.spawnWait).not.toHaveBeenCalled()
    expect(next.spawnWait).not.toHaveBeenCalled()
    expect(next.spawnWaitText).not.toHaveBeenCalled()
  })

  it('clears a lost transport even if close fails and allows reconnect', async () => {
    const backend = new WebAdbDeviceBackend()
    const old = await connect(backend, 'old')
    expect(backend.disconnected).toBe(old.disconnected)
    old.close.mockRejectedValueOnce(new Error('USB unavailable'))
    await expect(backend.disconnect()).rejects.toThrow('USB unavailable')
    expect(backend.isConnected).toBe(false)
    expect(backend.deviceInfo).toBeNull()
    const next = await connect(backend, 'next')
    expect(backend.disconnected).toBe(next.disconnected)
    expect(old.close).toHaveBeenCalledOnce()
  })

  it('does not cache a late app list on the next connection', async () => {
    const backend = new WebAdbDeviceBackend()
    const old = await connect(backend, 'old')
    let finish!: (output: string) => void
    old.spawnWaitText.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const apps = backend.getInstalledApps()
    await backend.disconnect()
    const next = await connect(backend, 'next')
    next.spawnWaitText.mockResolvedValue('package:next.app')
    finish('package:old.app')
    await expect(apps).rejects.toThrow()
    expect(await backend.getInstalledApps()).toEqual([{ packageName: 'next.app' }])
  })

  it('does not replay a failed device read on a newly connected phone', async () => {
    vi.useFakeTimers()
    const backend = new WebAdbDeviceBackend()
    const old = await connect(backend, 'old')
    old.spawnWaitText.mockRejectedValueOnce(new Error('read failed'))
    const outcome = backend.getInputMethods().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1)
    await backend.disconnect()
    const next = await connect(backend, 'next')
    await vi.advanceTimersByTimeAsync(3000)
    expect(next.spawnWaitText).not.toHaveBeenCalled()
    expect(await outcome).toBeInstanceOf(Error)
  })
})

function field(text = '', resourceId = 'search', password = false) {
  return parseUiAutomatorDumpXml(`<node package="demo" class="android.widget.EditText" focused="true"
    enabled="true" password="${password}" text="${text}" resource-id="demo:id/${resourceId}" bounds="[4,6][120,80]"/>`)
}

async function inputBackend() {
  const backend = new WebAdbDeviceBackend()
  const transport = await connect(backend, 'test')
  backend.setTimingConfig({ actionSettleMs: 0, doubleTapIntervalMs: 0, keyboardStepMs: 0 })
  const read = vi.spyOn(backend, 'getScreenTree')
  return { ...transport, backend, read }
}

function keyboardWithFailedRestore(argv: readonly string[]) {
  if (argv[1] === 'list') return Promise.resolve(ADB_KEYBOARD_IME)
  if (argv.includes('default_input_method')) return Promise.resolve('demo/.Original')
  if (argv.join(' ') === 'ime set demo/.Original') return Promise.reject(new Error('restore failure'))
  return Promise.resolve('')
}

describe('WebADB write delivery', () => {
  it('keeps the explicit keyboard preference after temporarily using an IME on the previous phone', async () => {
    const { backend, spawnWait, spawnWaitText, read } = await inputBackend()
    backend.setPreferAdbKeyboard(false)
    spawnWaitText.mockImplementation(async (argv) => argv[1] === 'list' ? ADB_KEYBOARD_IME : 'demo/.Original')
    read.mockResolvedValueOnce(field()).mockResolvedValueOnce(field('天气'))
    await backend.execute({ action: 'input_text', text: '天气' })
    expect(spawnWait).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining(['ADB_INPUT_B64']))
    const next = await connect(backend, 'next')
    read.mockResolvedValueOnce(field()).mockResolvedValueOnce(field('weather'))
    await backend.execute({ action: 'input_text', text: 'weather' })
    expect(next.spawnWaitText).not.toHaveBeenCalled()
    expect(next.spawnWait).toHaveBeenCalledExactlyOnceWith(['input', 'text', 'weather'])
  })

  it('does not report a partially completed clear as unsent after reconnection', async () => {
    const { backend, spawnWait, spawnWaitText, read } = await inputBackend()
    spawnWaitText.mockImplementation(keyboardWithFailedRestore)
    read.mockResolvedValue(field('old'))
    let next: Awaited<ReturnType<typeof connect>> | undefined
    spawnWait.mockImplementationOnce(async () => {
      next = await connect(backend, 'next')
      return new Uint8Array()
    })
    await expect(backend.execute({ action: 'input_text', text: 'new', clear: true }))
      .rejects.toMatchObject({ writeOutcome: 'unknown' })
    expect(spawnWait).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining(['ADB_CLEAR_TEXT']))
    expect(next?.spawnWait).not.toHaveBeenCalled()
    expect(next?.spawnWaitText).not.toHaveBeenCalled()
  })

  it('recovers a lost text receipt from one exact, read-only check without logging text', async () => {
    const { backend, spawnWait, read } = await inputBackend()
    read.mockResolvedValueOnce(field('sea')).mockResolvedValueOnce(field('search'))
    spawnWait.mockRejectedValueOnce(new Error('lost USB reply'))
    const record = vi.fn()
    const result = await backend.execute({ action: 'input_text', text: 'rch' }, { onDeviceCommand: record })
    expect(result).toContain('acknowledgement was lost')
    expect(result).toContain('verified in the same focused field')
    expect(spawnWait).toHaveBeenCalledExactlyOnceWith(['input', 'text', 'rch'])
    expect(record).toHaveBeenCalledExactlyOnceWith(['input', 'text', '<redacted>'])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it.each([field('wrong'), field('value', 'other'), field('value', 'search', true)])(
    'leaves a timed-out write unknown for a mismatched field or value', async (after) => {
      const { backend, spawnWait, read } = await inputBackend()
      read.mockResolvedValueOnce(field()).mockResolvedValueOnce(after)
      spawnWait.mockRejectedValueOnce(new DeviceBackendError('sensitive details', 'timeout'))
      const error = await backend.execute({ action: 'input_text', text: 'value' }).catch((caught) => caught)
      expect(error).toMatchObject({ writeOutcome: 'unknown', kind: 'timeout' })
      expect(error.message).not.toMatch(/value|sensitive details/)
      expect(spawnWait).toHaveBeenCalledOnce()
    },
  )

  it('requests review for an acknowledged command when the contents are unchanged', async () => {
    const { backend, spawnWait, read } = await inputBackend()
    read.mockResolvedValue(field('old'))
    await expect(backend.execute({ action: 'input_text', text: 'new' })).rejects.toMatchObject({
      writeOutcome: 'unknown', message: expect.stringContaining('command was accepted'),
    })
    expect(spawnWait).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('does not inspect an ambiguous or private field after dispatch', async () => {
    for (const before of [field('', 'search', true), field('', 'pin_code'), { nodes: [...field().nodes, ...field().nodes] }]) {
      const { backend, spawnWait, read } = await inputBackend()
      read.mockResolvedValue(before)
      spawnWait.mockRejectedValueOnce(new Error('receipt missing'))
      await expect(backend.execute({ action: 'input_text', text: 'value' })).rejects.toMatchObject({ writeOutcome: 'unknown' })
      expect(read).toHaveBeenCalledOnce()
      expect(spawnWait).toHaveBeenCalledOnce()
    }
  })

  it.each([['value', true], ['１２３４５６', false], ['123456', false]] as const)(
    'does not read back a sensitive write when its receipt is missing', async (text, sensitiveInput) => {
      const { backend, spawnWait, spawnWaitText, read } = await inputBackend()
      spawnWaitText.mockImplementation(keyboardWithFailedRestore)
      spawnWait.mockRejectedValueOnce(new Error('missing receipt'))
      await expect(backend.execute({ action: 'input_text', text }, { sensitiveInput }))
        .rejects.toMatchObject({ writeOutcome: 'unknown' })
      expect(spawnWait).toHaveBeenCalledOnce()
      expect(read).not.toHaveBeenCalled()
    },
  )

  it.each([true, false])('reports IME restoration independently after paste (lost receipt %s)', async (lost) => {
    const { backend, spawnWait, spawnWaitText, read } = await inputBackend()
    spawnWaitText.mockImplementation(keyboardWithFailedRestore)
    if (lost) spawnWait.mockRejectedValueOnce(new Error('lost reply'))
    read.mockResolvedValueOnce(field()).mockResolvedValueOnce(field('今天晴天'))
    await backend.execute({ action: 'set_clipboard', text: '今天晴天' })
    const summary = await backend.execute({ action: 'paste' })
    expect(summary).toContain('verified in the same focused field')
    expect(summary).toContain(INPUT_METHOD_RESTORE_WARNING)
    expect(summary).not.toContain('今天晴天')
    expect(spawnWait).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining(['ADB_INPUT_B64']))
  })

  it('keeps the IME warning when both the receipt and verification are unavailable', async () => {
    const { backend, spawnWait, spawnWaitText, read } = await inputBackend()
    spawnWaitText.mockImplementation(keyboardWithFailedRestore)
    spawnWait.mockRejectedValueOnce(new Error('lost reply'))
    read.mockResolvedValue({ nodes: [] })
    await expect(backend.execute({ action: 'input_text', text: '今天晴天' })).rejects.toMatchObject({
      writeOutcome: 'unknown', message: expect.stringContaining(INPUT_METHOD_RESTORE_WARNING),
    })
    expect(spawnWait).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledOnce()
  })

  it('only exposes a safe restore warning for acknowledged secret input', async () => {
    const { backend, spawnWait, spawnWaitText, read } = await inputBackend()
    spawnWaitText.mockImplementation(keyboardWithFailedRestore)
    const onDeviceCommand = vi.fn()
    const result = await backend.execute({ action: 'input_text', text: '保密' }, { sensitiveInput: true, onDeviceCommand })
    expect(result).toBe(`Input command accepted. ${INPUT_METHOD_RESTORE_WARNING}`)
    expect(read).not.toHaveBeenCalled()
    expect(onDeviceCommand).not.toHaveBeenCalled()
    expect(spawnWait).toHaveBeenCalledOnce()
  })

  it('does not treat an uncertain clear as dispatch of the text', async () => {
    const { backend, spawnWait, spawnWaitText, read } = await inputBackend()
    spawnWaitText.mockImplementation(keyboardWithFailedRestore)
    spawnWait.mockRejectedValueOnce(new Error('uncertain clear'))
    read.mockResolvedValueOnce(field('old')).mockResolvedValueOnce(field('new'))
    await expect(backend.execute({ action: 'input_text', text: 'new', clear: true })).rejects.toMatchObject({
      writeOutcome: 'unknown', message: expect.stringContaining(INPUT_METHOD_RESTORE_WARNING),
    })
    expect(spawnWait).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining(['ADB_CLEAR_TEXT']))
    expect(read).toHaveBeenCalledOnce()
  })

  it('classifies an unavailable keyboard before dispatch as unsent', async () => {
    const { backend, spawnWait, read } = await inputBackend()
    read.mockResolvedValue(field())
    await expect(backend.execute({ action: 'input_text', text: '今天晴天' })).rejects.toMatchObject({ writeOutcome: 'not_sent' })
    expect(spawnWait).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledOnce()
  })

  it('never verifies text on a replacement transport', async () => {
    const { backend, spawnWait, read } = await inputBackend()
    read.mockResolvedValueOnce(field()).mockResolvedValueOnce(field('search'))
    spawnWait.mockImplementationOnce(async () => {
      await backend.disconnect()
      await connect(backend, 'other')
      throw new Error('lost receipt')
    })
    await expect(backend.execute({ action: 'input_text', text: 'search' })).rejects.toMatchObject({ writeOutcome: 'unknown' })
    expect(spawnWait).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledOnce()
  })
})

describe('WebADB capture and display settings', () => {
  it('keeps the stay-awake restore value when the change receipt is lost', async () => {
    const backend = new WebAdbDeviceBackend()
    const { spawnWaitText } = await connect(backend, 'old', async (argv) => {
      if (argv[0] === 'svc') throw new Error('USB response lost')
      return '7'
    })
    await backend.disconnect()
    expect(spawnWaitText).toHaveBeenCalledExactlyOnceWith(['settings', 'put', 'global', 'stay_on_while_plugged_in', '7'])
    const next = await connect(backend, 'next')
    await backend.disconnect()
    expect(next.spawnWaitText).not.toHaveBeenCalled()
  })

  it.each(['get', 'put'])('bounds a hung stay-awake %s so the transport can be released', async (operation) => {
    vi.useFakeTimers()
    const backend = new WebAdbDeviceBackend()
    const connecting = connect(backend, 'test', async (argv) => {
      if (argv[1] === operation) return new Promise<string>(() => {})
      return '0'
    })
    await vi.runAllTimersAsync()
    const { close, spawnWait } = await connecting
    const closing = backend.disconnect()
    await vi.runAllTimersAsync()
    await closing
    expect(close).toHaveBeenCalledOnce()
    if (operation === 'get') expect(spawnWait).not.toHaveBeenCalled()
  })

  it.each([['', '1'], ['120', ' '], ['Permission denied', '1'], ['0', 'unknown']])(
    'does not dim or delete settings after an ambiguous read [%s, %s]', async (brightness, mode) => {
      const { backend, spawnWaitText } = await inputBackend()
      spawnWaitText.mockResolvedValueOnce(brightness).mockResolvedValueOnce(mode)
      await expect(backend.startScreenBlackout()).rejects.toThrow('original screen setting')
      await backend.disconnect()
      expect(spawnWaitText).toHaveBeenCalledTimes(2)
    },
  )

  it('restores the mode even on failed brightness restore and keeps only that failed field', async () => {
    const { backend, spawnWaitText } = await inputBackend()
    spawnWaitText.mockResolvedValueOnce('80').mockResolvedValueOnce('1')
    await backend.startScreenBlackout()
    spawnWaitText.mockClear().mockRejectedValueOnce(new Error('lost reply'))
    await expect(backend.stopScreenBlackout()).rejects.toMatchObject({ writeOutcome: 'unknown' })
    expect(spawnWaitText.mock.calls.map(([command]) => command.join(' '))).toEqual([
      'settings put system screen_brightness 80',
      'settings put system screen_brightness_mode 1',
    ])
    spawnWaitText.mockClear()
    await expect(backend.startScreenBlackout()).rejects.toThrow('Restore the previous')
    await backend.stopScreenBlackout()
    await backend.disconnect()
    expect(spawnWaitText).toHaveBeenCalledExactlyOnceWith(['settings', 'put', 'system', 'screen_brightness', '80'])
  })

  it('shares concurrent stop and disconnect cleanup without transferring failed settings', async () => {
    const { backend, spawnWaitText } = await inputBackend()
    spawnWaitText.mockResolvedValueOnce('80').mockResolvedValueOnce('1')
    await backend.startScreenBlackout()
    spawnWaitText.mockClear().mockResolvedValueOnce('').mockRejectedValueOnce(new Error('lost reply'))
    const stop = backend.stopScreenBlackout()
    const closing = backend.disconnect()
    const next = await connect(backend, 'next')
    await expect(stop).rejects.toMatchObject({ writeOutcome: 'unknown' })
    await closing
    expect(spawnWaitText).toHaveBeenCalledTimes(2)
    await backend.disconnect()
    expect(next.spawnWaitText).not.toHaveBeenCalled()
  })

  it('does not retain raw PNG bytes alongside the screenshot', async () => {
    const { backend, spawnWait } = await inputBackend()
    const png = new Uint8Array(24)
    png.set([137, 80, 78, 71, 13, 10, 26, 10])
    png[19] = 40
    png[23] = 60
    spawnWait.mockResolvedValueOnce(png)
    const screenshot = await backend.screenshot()
    expect(screenshot.screen).toEqual({ width: 40, height: 60 })
    expect(screenshot.bytes).toBeUndefined()
  })

  it('cancels a hung settle capture without a retry or late image processing', async () => {
    vi.useFakeTimers()
    const { backend, spawnWait } = await inputBackend()
    const screenshot = vi.spyOn(backend, 'screenshot')
    const decode = vi.fn()
    vi.stubGlobal('createImageBitmap', decode)
    backend.setTimingConfig({ actionSettleMs: 500, doubleTapIntervalMs: 0, keyboardStepMs: 0 })
    const controller = new AbortController()
    let finish!: (bytes: Uint8Array) => void
    spawnWait.mockResolvedValueOnce(new Uint8Array()).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const pending = backend.execute({ action: 'tap', x: 10, y: 20 }, { signal: controller.signal })
    await vi.advanceTimersByTimeAsync(500)
    expect(spawnWait).toHaveBeenLastCalledWith(['screencap', '-p'])
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    finish(new Uint8Array())
    await vi.advanceTimersByTimeAsync(30_000)
    expect(screenshot).not.toHaveBeenCalled()
    expect(decode).not.toHaveBeenCalled()
    expect(spawnWait).toHaveBeenCalledTimes(2)
  })

  it('does not modify settings if the original brightness read fails', async () => {
    vi.useFakeTimers()
    const { backend, spawnWaitText } = await inputBackend()
    spawnWaitText.mockImplementation(async (argv) => {
      if (argv.includes('screen_brightness')) throw new Error('read failed')
      return '1'
    })
    const failure = expect(backend.startScreenBlackout()).rejects.toThrow('read failed')
    await vi.runAllTimersAsync()
    await failure
    expect(spawnWaitText.mock.calls.filter(([command]) => ['put', 'delete'].includes(command[1]))).toHaveLength(0)
  })

  it('restores a zero brightness value and removes only a previously unset mode', async () => {
    const { backend, spawnWaitText } = await inputBackend()
    spawnWaitText.mockResolvedValueOnce('0').mockResolvedValueOnce('null')
    await backend.startScreenBlackout()
    spawnWaitText.mockClear()
    await backend.stopScreenBlackout()
    expect(spawnWaitText.mock.calls.map(([command]) => command.join(' '))).toEqual([
      'settings put system screen_brightness 0',
      'settings delete system screen_brightness_mode',
    ])
  })
})
