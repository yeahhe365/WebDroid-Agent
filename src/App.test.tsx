// @vitest-environment jsdom
/// <reference types="node" />

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { DeviceBackendError } from './adapters/deviceTypes'
// Keep the interaction test's first model request independent of the time
// Vitest takes to transform the lazily loaded agent on a cold run.
import './lib/agent'
import { createAgentThread, recordThreadStatus, recordThreadUserMessage, startThreadTurn } from './lib/agentThread'
import { beginThreadRun } from './lib/taskRuns'
import { ThreadConflictError } from './lib/threadStore'
import { APP_COPY } from './lib/appCopy'
import * as fileExport from './lib/fileExport'
import * as modelClient from './lib/openAiClient'
import type { OpenAiClient } from './lib/openAiTypes'
import type { TrajectoryArtifact } from './lib/trajectory'

const backendMock = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  screenshot: vi.fn(),
  getScreenTree: vi.fn(),
  getDeviceState: vi.fn(),
  getInputMethods: vi.fn(),
  getInstalledApps: vi.fn(),
  installAdbKeyboard: vi.fn(),
  enableAdbKeyboard: vi.fn(),
  startScreenBlackout: vi.fn(),
  stopScreenBlackout: vi.fn(),
  execute: vi.fn(),
  setPreferAdbKeyboard: vi.fn(),
  setTimingConfig: vi.fn(),
}))

const webUsbMock = vi.hoisted(() => ({ supported: true }))

const threadStoreMock = vi.hoisted(() => {
  const store = {
    save: vi.fn(),
    load: vi.fn(),
    loadLatest: vi.fn(),
    list: vi.fn(),
    delete: vi.fn(),
    clear: vi.fn(),
  }
  return {
    store,
    createIndexedDbThreadStore: vi.fn(() => store),
    createSettingsSnapshot: vi.fn(({ modelConfig, ...rest }) => ({
      ...rest,
      ...(modelConfig
        ? {
            modelConfig: {
              baseUrl: modelConfig.baseUrl,
              model: modelConfig.model,
              reasoningEffort: modelConfig.reasoningEffort,
              stream: modelConfig.stream,
            },
          }
        : {}),
    })),
  }
})

vi.mock('./adapters/webAdbBackend', () => ({
  WebAdbDeviceBackend: vi.fn(function MockWebAdbDeviceBackend() {
    return backendMock
  }),
  isWebUsbSupported: () => true,
}))

vi.mock('./adapters/webUsbSupport', () => ({
  isWebUsbSupported: () => webUsbMock.supported,
}))

vi.mock('./lib/threadStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/threadStore')>(),
  createIndexedDbThreadStore: threadStoreMock.createIndexedDbThreadStore,
  createSettingsSnapshot: threadStoreMock.createSettingsSnapshot,
}))

function readMediaBlock(css: string, query: string) {
  const start = css.indexOf(`@media (${query}) {`)
  if (start < 0) {
    return ''
  }

  let depth = 0
  let hasOpened = false
  for (let index = start; index < css.length; index += 1) {
    if (css[index] === '{') {
      depth += 1
      hasOpened = true
    }
    if (css[index] === '}') {
      depth -= 1
    }
    if (hasOpened && depth === 0 && index > start) {
      return css.slice(start, index + 1)
    }
  }

  return css.slice(start)
}

function mockSystemColorScheme(matches: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>()

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn((event: string, listener: (event: MediaQueryListEvent) => void) => {
        if (event === 'change') {
          listeners.add(listener)
        }
      }),
      removeEventListener: vi.fn((event: string, listener: (event: MediaQueryListEvent) => void) => {
        if (event === 'change') {
          listeners.delete(listener)
        }
      }),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

const compactSectionCss = readFileSync('src/styles/compact-section.css', 'utf8')
const chatPanelCss = readFileSync('src/styles/chat-panel.css', 'utf8')
const configPanelCss = readFileSync('src/styles/config-panel.css', 'utf8')
const controlsCss = readFileSync('src/styles/controls.css', 'utf8')
const primitivesCss = readFileSync('src/styles/primitives.css', 'utf8')
const installedAppsCss = readFileSync('src/styles/installed-apps.css', 'utf8')
const layoutCss = readFileSync('src/styles/layout.css', 'utf8')
const responsiveCss = readFileSync('src/styles/responsive.css', 'utf8')
const runLogCss = readFileSync('src/styles/run-log.css', 'utf8')
const settingsDialogCss = readFileSync('src/styles/settings-dialog.css', 'utf8')
const packageVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
  .version

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
}

async function settleAsyncWork() {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve()
  }
}

async function expandConfigurationPanel() {
  if (document.querySelector('.config-panel')) {
    return
  }
  const openButton = screen.getByRole('button', {
    name: /open configuration|打开配置/i,
  })
  fireEvent.click(openButton)
  await waitFor(() => expect(document.querySelector('.config-panel')).toBeTruthy())
}

async function openInspectDrawer() {
  if (!document.querySelector('.inspect-drawer')) {
    fireEvent.click(
      screen.getByRole('button', { name: /open inspect|打开检查/i }),
    )
  }
  await screen.findByRole('heading', { name: /run log|运行日志/i })
}

function expectScreenshotSource(
  img: HTMLElement,
  expectedDataUrl: string,
) {
  const src = img.getAttribute('src') ?? ''
  // Display path converts data: URLs to blob: object URLs for cheaper paints.
  expect(src === expectedDataUrl || src.startsWith('blob:')).toBe(true)
}

async function connectDeviceFromPanel(buttonName: RegExp = /^connect$/i) {
  await expandConfigurationPanel()
  const configPanel = document.querySelector('.config-panel') as HTMLElement
  fireEvent.click(within(configPanel).getByRole('button', { name: buttonName }))
}

async function waitForConnectedDeviceName(name = 'Pixel') {
  await waitFor(() => {
    expect(screen.getAllByText(name).length).toBeGreaterThan(0)
  })
}

async function openInstalledAppsDialog() {
  await expandConfigurationPanel()
  const configPanel = document.querySelector('.config-panel') as HTMLElement
  fireEvent.click(within(configPanel).getByRole('button', { name: /installed apps/i }))
  return screen.findByRole('dialog', { name: /installed apps/i })
}

function selectSettingsTab(settingsDialog: HTMLElement, name: RegExp) {
  fireEvent.click(within(settingsDialog).getByRole('tab', { name }))
}

describe('App', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    webUsbMock.supported = true

    const values = new Map<string, string>()
    const storage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        values.set(key, value)
      }),
      clear: vi.fn(() => {
        values.clear()
      }),
    }
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: storage,
    })
    // Default tests enter the agent workspace; setup-home coverage opts out.
    storage.setItem('webdroid-setup-dismissed', '1')
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-system-theme')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: undefined,
    })
    Object.defineProperty(globalThis.navigator, 'storage', {
      configurable: true,
      value: {
        estimate: vi.fn(async () => ({
          quota: 64 * 1024 * 1024,
          usage: 5 * 1024 * 1024,
        })),
      },
    })

    backendMock.connect.mockResolvedValue({
      serial: 'device-1',
      name: 'Pixel',
    })
    backendMock.screenshot.mockResolvedValue({
      bytes: new Uint8Array(),
      dataUrl: 'data:image/png;base64,abc123',
      screen: { width: 1080, height: 2400 },
    })
    backendMock.getDeviceState.mockResolvedValue({
      app: 'Chrome',
      packageName: 'com.android.chrome',
      keyboard: 'com.android.adbkeyboard/.AdbIME',
    })
    backendMock.getInputMethods.mockResolvedValue('com.android.adbkeyboard/.AdbIME')
    backendMock.getInstalledApps.mockResolvedValue([
      {
        label: 'Gmail',
        packageName: 'com.google.android.gm',
      },
      {
        label: 'Chrome',
        packageName: 'com.android.chrome',
      },
    ])
    backendMock.installAdbKeyboard.mockResolvedValue('installed')
    backendMock.enableAdbKeyboard.mockResolvedValue('enabled')
    backendMock.startScreenBlackout.mockResolvedValue('screen dimmed')
    backendMock.stopScreenBlackout.mockResolvedValue('screen restored')
    backendMock.execute.mockResolvedValue('ok')
    threadStoreMock.store.save.mockResolvedValue(undefined)
    threadStoreMock.store.load.mockResolvedValue(null)
    threadStoreMock.store.loadLatest.mockResolvedValue(null)
    threadStoreMock.store.list.mockResolvedValue([])
    threadStoreMock.store.delete.mockResolvedValue(undefined)
    threadStoreMock.store.clear.mockResolvedValue(undefined)
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn<typeof fetch>(async () =>
        jsonResponse({
          stargazers_count: 123,
          forks_count: 45,
          open_issues_count: 6,
        }),
      ),
    })
    // ponytail: jsdom's window.confirm returns undefined (falsy); delete-flow tests need true.
    vi.stubGlobal('confirm', () => true)
  })

  afterEach(() => {
    // A failing assertion must not leak a spy (e.g. a download mock) into the
    // next test in this file.
    vi.restoreAllMocks()
    cleanup()
    localStorage.clear()
  })

  it('uses the same vector logo in the topbar and empty chat', () => {
    render(<App />)

    const logo = screen.getByRole('img', { name: /webdroid agent logo/i })

    expect(logo.getAttribute('src')).toBe('/webdroid-agent-logo.svg')
    expect(document.querySelector('.chat-empty-icon')?.getAttribute('src')).toBe(logo.getAttribute('src'))
  })

  it('opens and closes the tutorial panel from the topbar', async () => {
    await import('./components/TutorialPanel')
    render(<App />)

    const tutorialButton = screen.getByRole('button', { name: /open tutorial/i })
    expect(tutorialButton.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region', { name: /tutorial/i })).toBeNull()

    fireEvent.click(tutorialButton)

    expect(tutorialButton.getAttribute('aria-expanded')).toBe('true')
    expect(tutorialButton.getAttribute('aria-controls')).toBe('tutorial-panel')
    expect(tutorialButton.getAttribute('aria-label')).toBe('Close tutorial')
    const tutorial = await screen.findByRole('region', { name: /tutorial/i })
    expect(within(tutorial).getByText('Quick start')).toBeTruthy()
    expect(within(tutorial).getByText('Connect Android device')).toBeTruthy()
    expect(within(tutorial).getByText('FAQ')).toBeTruthy()
    expect(
      within(tutorial).getByText(/If the connection fails, run adb kill-server/),
    ).toBeTruthy()
    expect(within(tutorial).getByText('What if taps land in the wrong place?')).toBeTruthy()

    fireEvent.click(tutorialButton)

    expect(tutorialButton.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region', { name: /tutorial/i })).toBeNull()

    fireEvent.click(tutorialButton)

    const reopenedTutorial = await screen.findByRole('region', { name: /tutorial/i })

    fireEvent.click(within(reopenedTutorial).getByRole('button', { name: /close tutorial/i }))

    expect(screen.queryByRole('region', { name: /tutorial/i })).toBeNull()
  })

  it('closes the tutorial panel when settings opens', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /open tutorial/i }))
    expect(await screen.findByRole('region', { name: /tutorial/i })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))

    expect(screen.queryByRole('region', { name: /tutorial/i })).toBeNull()
    expect(await screen.findByRole('dialog', { name: /settings/i })).toBeTruthy()
  })

  it('closes the tutorial panel when pressing Escape', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /open tutorial/i }))
    expect(await screen.findByRole('region', { name: /tutorial/i })).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(screen.queryByRole('region', { name: /tutorial/i })).toBeNull()
  })

  it('shows the app version in settings', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))

    const dialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(dialog, /project/i)

    expect(within(dialog).getByText(packageVersion)).toBeTruthy()
  })

  it('locks background scrolling while app modal dialogs are open', async () => {
    document.body.style.overflow = 'auto'
    document.body.style.overscrollBehavior = 'auto'

    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })

    await waitFor(() => {
      expect(document.body.style.overflow).toBe('hidden')
      expect(document.body.style.overscrollBehavior).toBe('contain')
    })

    fireEvent.click(within(settingsDialog).getByRole('button', { name: /close settings/i }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /settings/i })).toBeNull()
      expect(document.body.style.overflow).toBe('auto')
      expect(document.body.style.overscrollBehavior).toBe('auto')
    })
  })

  it('clears run log entries from the inspect drawer', async () => {
    // A cold Vite transform can outlast the interaction query on a busy host.
    await import('./components/RunLog')
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /new chat/i }))
    fireEvent.click(screen.getByRole('button', { name: /open inspect/i }))
    expect(screen.getAllByText('New chat started').length).toBeGreaterThan(0)

    fireEvent.click(await screen.findByRole('button', { name: /^clear$/i }))

    expect(screen.queryByText('New chat started')).toBeNull()
    expect(screen.getAllByText('No events yet').length).toBeGreaterThan(0)
  })

  it('opens inspect as a drawer from the command bar', async () => {
    render(<App />)

    expect(screen.queryByRole('dialog', { name: /^inspect$/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /open inspect/i }))
    expect(await screen.findByRole('dialog', { name: /^inspect$/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /close inspect panel/i }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /^inspect$/i })).toBeNull()
    })
  })

  it('clears run log entries from settings', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /new chat/i }))
    await openInspectDrawer()
    expect(screen.getAllByText('New chat started').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /data management/i)
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /clear run log/i }))

    fireEvent.click(within(settingsDialog).getByRole('button', { name: /close settings/i }))
    await openInspectDrawer()
    expect(screen.queryByText('New chat started')).toBeNull()
    expect(screen.getAllByText('No events yet').length).toBeGreaterThan(0)
  })

  it('exports the most recent run as a trajectory file', async () => {
    const download = vi.spyOn(fileExport, 'downloadJsonFile').mockImplementation(() => {})
    const thread = createAgentThread('Export this run', { id: 'trajectory-thread', now: 1000 })
    const turnBase = {
      task: thread.task,
      deviceSnapshot: {
        currentApp: 'Chrome',
        deviceState: { app: 'Chrome', packageName: 'com.android.chrome' },
        screenshot: {
          dataUrl: 'data:image/png;base64,INLINE-SCREENSHOT-MUST-NOT-BE-EXPORTED',
          screen: { width: 1080, height: 2400 },
        },
      },
      modelOutput: '{"action":"wait","ms":1}',
      action: { action: 'wait' as const, ms: 1 },
      executionAction: { action: 'wait' as const, ms: 1 },
      preview: 'wait 1ms',
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
      status: 'done' as const,
    }
    // Two runs in one thread: only a fixture with an older run can prove that
    // "newest run wins" rather than "first matching turn wins".
    startThreadTurn(thread, {
      ...turnBase,
      index: 1,
      runId: 'run_older',
      promptContext: 'OLDER-RUN-CONTEXT-MUST-NOT-BE-EXPORTED',
    })
    const newestTurn = startThreadTurn(thread, {
      ...turnBase,
      index: 2,
      runId: 'run_newest',
      promptContext: 'PROMPT-CONTEXT-MUST-NOT-BE-EXPORTED',
    })
    // Only `screenshotReferences` can carry pixels into the projection, so this
    // reference is what gives the "no inline image" half of the test teeth.
    thread.screenshotReferences = [
      {
        id: 'screenshot-step-2',
        step: 2,
        title: 'Step #2',
        currentApp: 'Chrome',
        deviceState: { app: 'Chrome', packageName: 'com.android.chrome' },
        screenshot: {
          bytes: new Uint8Array([1, 2, 3]),
          dataUrl: 'data:image/png;base64,INLINE-SCREENSHOT-MUST-NOT-BE-EXPORTED',
          modelDataUrl: 'data:image/png;base64,INLINE-SCREENSHOT-MUST-NOT-BE-EXPORTED',
          screen: { width: 1080, height: 2400 },
          modelScreen: { width: 540, height: 1200 },
        },
        createdAt: 1000,
      },
    ]
    threadStoreMock.store.loadLatest.mockResolvedValue(thread)

    render(<App />)
    const conversation = screen.getByLabelText('Conversation')
    expect(await within(conversation).findByText('Export this run')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /data management/i)
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /export trajectory/i }))

    expect(download).toHaveBeenCalledWith(
      'webdroid-agent-trajectory.json',
      expect.objectContaining({ kind: 'webdroid.trajectory', schemaVersion: 1 }),
    )
    const artifact = download.mock.calls[0]?.[1] as TrajectoryArtifact
    expect(artifact.run.runId).toBe('run_newest')
    expect(artifact.steps.map((step) => step.turnId)).toEqual([newestTurn.id])
    const serialized = JSON.stringify(artifact)
    expect(serialized).not.toContain('PROMPT-CONTEXT-MUST-NOT-BE-EXPORTED')
    expect(serialized).not.toContain('OLDER-RUN-CONTEXT-MUST-NOT-BE-EXPORTED')
    expect(serialized).not.toContain('INLINE-SCREENSHOT-MUST-NOT-BE-EXPORTED')
    expect(serialized).not.toContain('data:image')
    // The reference itself survives — geometry only, no pixels.
    expect(artifact.steps[0]?.screenshot).toStrictEqual({
      id: 'screenshot-step-2',
      step: 2,
      screen: { width: 1080, height: 2400 },
      modelScreen: { width: 540, height: 1200 },
    })
  })

  it('logs instead of exporting a trajectory when there is no run yet', async () => {
    const download = vi.spyOn(fileExport, 'downloadJsonFile').mockImplementation(() => {})

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /data management/i)
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /export trajectory/i }))
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /close settings/i }))

    expect(download).not.toHaveBeenCalled()
    await openInspectDrawer()
    expect(screen.getAllByText('No run to export yet.').length).toBeGreaterThan(0)
  })

  it('opens the source run, exports its recorded model and keeps global inspect and export separate', async () => {
    const download = vi.spyOn(fileExport, 'downloadJsonFile').mockImplementation(() => {})
    const thread = createAgentThread('Check the weather', { now: 100 })
    const addStep = (index: number, now: number) => startThreadTurn(thread, {
      index,
      now,
      task: thread.task,
      deviceSnapshot: { currentApp: 'Weather', deviceState: { app: 'Weather' } },
      promptContext: '',
      modelOutput: '{"action":"wait","ms":1}',
      action: { action: 'wait', ms: 1 },
      executionAction: { action: 'wait', ms: 1 },
      preview: `Observation ${index}`,
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
      status: 'executed',
    })
    beginThreadRun(thread, { runId: 'original', modelConfig: { model: 'first-model' }, now: 110 })
    const first = addStep(1, 120)
    recordThreadStatus(thread, 'paused', 'Paused', { now: 130 })
    beginThreadRun(thread, { runId: 'resumed', modelConfig: { model: 'second-model' }, now: 140 })
    addStep(2, 150).progress = [{ id: 'city', label: 'City', source: { step: 1, kind: 'screen' } }]
    recordThreadStatus(thread, 'done', 'Read weather', { now: 160 })
    recordThreadUserMessage(thread, 'Read the battery level', { now: 170 })
    beginThreadRun(thread, { runId: 'latest', modelConfig: { model: 'last-model' }, now: 180 })
    // A failed initial request can leave the latest run without a step.
    recordThreadStatus(thread, 'error', 'Offline', { now: 190 })
    threadStoreMock.store.loadLatest.mockResolvedValue(thread)
    render(<App />)

    const conversation = screen.getByLabelText('Conversation')
    fireEvent.click(await within(conversation).findByRole('button', { name: /open source step.*step 1/i }))
    const drawer = await screen.findByRole('dialog', { name: 'Inspect' })
    expect(await within(drawer).findByText('first-model')).toBeTruthy()
    expect(within(drawer).queryByText('second-model')).toBeNull()
    expect(drawer.querySelector('[aria-current="location"]')?.textContent).toContain('Observation 1')
    expect(drawer.querySelector('.inspect-drawer-subtitle')).toBeNull()
    fireEvent.click(within(drawer).getByRole('button', { name: /export this run/i }))
    const artifact = download.mock.calls[0][1] as TrajectoryArtifact
    expect(artifact.run).toMatchObject({
      runId: 'original', task: 'Check the weather', status: 'paused', stepTurnIds: [first.id],
    })
    expect(artifact.model.model).toBe('first-model')
    fireEvent.click(within(drawer).getByRole('button', { name: /close inspect panel/i }))

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const settings = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settings, /data management/i)
    fireEvent.click(within(settings).getByRole('button', { name: /export trajectory/i }))
    const latest = download.mock.calls[1][1] as TrajectoryArtifact
    expect(latest.run).toMatchObject({ runId: 'latest', task: 'Read the battery level', status: 'error' })
    expect(latest.model.model).toBe('last-model')
    expect(latest.steps).toEqual([])
    fireEvent.click(within(settings).getByRole('button', { name: /close settings/i }))

    fireEvent.click(within(conversation).getAllByRole('button', { name: 'View process' })[1])
    const resumed = await screen.findByRole('dialog', { name: 'Inspect' })
    expect(await within(resumed).findByText('second-model')).toBeTruthy()
    expect(resumed.querySelector('[aria-current="location"]')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    await openInspectDrawer()
    const globalLog = screen.getByRole('dialog', { name: 'Inspect' })
    expect(within(globalLog).getByRole('button', { name: 'Clear' })).toBeTruthy()
    expect(within(globalLog).queryByRole('button', { name: /export this run/i })).toBeNull()
  })

  it('only prefers the UI tree after opting in and restores the choice on reload', async () => {
    const openPreference = async () => {
      await expandConfigurationPanel()
      fireEvent.click(screen.getByText('Model settings'))
      return screen.getByRole('checkbox', { name: /prefer the android ui tree/i }) as HTMLInputElement
    }
    const first = render(<App />)
    const preference = await openPreference()
    expect(preference.checked).toBe(false)
    fireEvent.click(preference)
    first.unmount()
    const second = render(<App />)
    const restored = await openPreference()
    expect(restored.checked).toBe(true)
    fireEvent.click(restored)
    second.unmount()
    render(<App />)
    expect((await openPreference()).checked).toBe(false)
  })

  it('renders advanced optimization controls', async () => {
    render(<App />)
    await expandConfigurationPanel()

    const configPanel = document.querySelector('.config-panel') as HTMLElement
    fireEvent.click(screen.getByText('Model settings'))

    expect(screen.getByLabelText(/thinking depth/i)).toBeTruthy()
    expect(screen.getByLabelText(/stream model responses/i)).toBeTruthy()
    expect(within(configPanel).getByLabelText(/use adb keyboard for text/i)).toBeTruthy()
    expect(within(configPanel).getByLabelText(/confirm sensitive actions/i)).toBeTruthy()
    expect(within(configPanel).getByLabelText(/unrestricted mode/i)).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: /toolbox/i })).toBeNull()
  })

  it('persists the configured model thinking depth', async () => {
    render(<App />)

    await expandConfigurationPanel()
    fireEvent.click(screen.getByText('Model settings'))
    fireEvent.change(screen.getByLabelText(/thinking depth/i), {
      target: { value: 'high' },
    })

    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      expect.stringContaining('"reasoningEffort":"high"'),
    )
  })

  it('keeps model and device connection controls in the configuration drawer', async () => {
    render(<App />)
    await expandConfigurationPanel()

    const configPanel = document.querySelector('.config-panel')
    expect(configPanel).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Model settings')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Device')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Tools')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Enable ADB text input')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Run Doctor')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Installed apps')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Device options')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Use ADB Keyboard for text')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Confirm sensitive actions')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Unrestricted mode')).toBeTruthy()
    expect(within(configPanel as HTMLElement).queryByText('Preferences')).toBeNull()
    expect(within(configPanel as HTMLElement).getByLabelText(/memory/i)).toBeTruthy()
    expect(
      within(configPanel as HTMLElement).getByLabelText(/dim screen during auto control/i),
    ).toBeTruthy()
    expect(within(configPanel as HTMLElement).queryByText('Direct commands')).toBeNull()
    expect(screen.queryByRole('button', { name: /open toolbox/i })).toBeNull()
    expect(screen.queryByRole('dialog', { name: /toolbox/i })).toBeNull()
  })

  it('keeps the status overview out of the configuration drawer', async () => {
    render(<App />)
    await expandConfigurationPanel()

    const configPanel = document.querySelector('.config-panel') as HTMLElement

    expect(within(configPanel).queryByRole('region', { name: /configuration overview/i })).toBeNull()
    expect(configPanel.querySelector('.config-overview')).toBeNull()
    expect(within(configPanel).queryByText('Setup needed')).toBeNull()
    expect(within(configPanel).queryByText('Model status')).toBeNull()
    expect(within(configPanel).queryByText('Device status')).toBeNull()
  })

  it('keeps configuration out of the main workspace until opened from the command bar', async () => {
    render(<App />)

    expect(document.querySelector('.config-panel')).toBeNull()
    expect(screen.queryByText('Model settings')).toBeNull()
    expect(screen.getByRole('button', { name: /open configuration|打开配置/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /open inspect|打开检查/i })).toBeTruthy()

    await expandConfigurationPanel()
    expect(document.querySelector('.config-panel')).toBeTruthy()
    expect(screen.getByText('Model settings')).toBeTruthy()
  })

  it('uses a two-column chat | phone operator workspace', () => {
    const compactWorkspaceBreakpoint = readMediaBlock(responsiveCss, 'max-width: 1199px')

    expect(layoutCss).toMatch(
      /\.workspace\s*\{[\s\S]*grid-template-columns:\s*minmax\(380px,\s*1fr\)\s+minmax\(360px,\s*0\.92fr\)/,
    )
    expect(layoutCss).toMatch(
      /\.workspace-running\s*\{[\s\S]*grid-template-columns:\s*minmax\(320px,\s*0\.78fr\)\s+minmax\(400px,\s*1\.12fr\)/,
    )
    expect(layoutCss).toMatch(/\.phone-column\s*\{[\s\S]*width:\s*100%/)
    expect(layoutCss).toContain('.config-drawer')
    expect(layoutCss).toContain('.inspect-drawer')
    expect(layoutCss).toMatch(
      /\.inspect-drawer\s+\.log-section\s*\{[\s\S]*display:\s*flex/,
    )
    expect(layoutCss).toMatch(
      /\.inspect-drawer\s+\.log-section\s*\{[\s\S]*flex-direction:\s*column/,
    )
    expect(layoutCss).toMatch(
      /\.inspect-drawer\s+\.log-section\s*\{[\s\S]*flex:\s*1\s+1\s+auto/,
    )
    expect(layoutCss).toMatch(
      /\.inspect-drawer\s+\.log-section\s*\{[\s\S]*min-height:\s*0/,
    )
    expect(layoutCss).toMatch(
      /\.inspect-drawer\s+\.log-section\s*\{[\s\S]*padding:\s*0/,
    )
    expect(compactWorkspaceBreakpoint).toMatch(
      /\.workspace[\s\S]*grid-template-columns:\s*minmax\(320px,\s*1fr\)\s+minmax\(300px,\s*0\.9fr\)/,
    )
  })

  it('shows setup home until the user dismisses it or becomes ready', () => {
    localStorage.clear()
    render(<App />)

    const setup = screen.getByRole('region', { name: /getting started/i })
    expect(setup).toBeTruthy()
    expect(within(setup).getAllByRole('button', { name: /connect an android device/i })).toHaveLength(1)
    expect(within(setup).getAllByRole('button', { name: /configure a vision model/i })).toHaveLength(1)
    expect(document.querySelector('.workspace')).toBeNull()

    fireEvent.click(within(setup).getByRole('button', { name: /skip to workspace/i }))

    expect(document.querySelector('.workspace')).toBeTruthy()
    expect(localStorage.setItem).toHaveBeenCalledWith('webdroid-setup-dismissed', '1')
  })

  it('fills a setup sample into the chat draft without connecting or sending anything', async () => {
    localStorage.clear()
    render(<App />)

    const copy = APP_COPY['en-US']
    fireEvent.click(screen.getByRole('button', { name: /fill sample/i }))

    expect(await screen.findByRole('textbox', { name: copy.chatMessage })).toHaveProperty(
      'value', copy.quickStartPrompts[0],
    )
    expect(document.querySelector('.setup-home')).toBeNull()
    expect(backendMock.connect).not.toHaveBeenCalled()
    expect(backendMock.execute).not.toHaveBeenCalled()
  })

  it('keeps a new draft in place when the previous chat finishes loading late', async () => {
    const saved = createAgentThread('Earlier chat', { id: 'saved', now: 100 })
    let finishLoading!: (thread: typeof saved) => void
    threadStoreMock.store.loadLatest.mockReturnValueOnce(new Promise((resolve) => { finishLoading = resolve }))
    render(<App />)
    const composer = screen.getByRole('textbox', { name: 'Chat message' })
    fireEvent.change(composer, { target: { value: 'New draft' } })
    await act(async () => { finishLoading(saved) })
    expect(composer).toHaveProperty('value', 'New draft')
    expect(screen.queryByText('Earlier chat')).toBeNull()
    expect(threadStoreMock.store.list).toHaveBeenCalled()
  })

  it('restores a refused submission alongside new input without a false saving notice', async () => {
    let fail!: () => void
    threadStoreMock.store.save.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error('Quota')) }))
    render(<App />)
    const composer = screen.getByRole('textbox', { name: 'Chat message' })
    fireEvent.change(composer, { target: { value: 'First request' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    fireEvent.change(composer, { target: { value: 'New draft' } })
    expect(screen.queryByText(/Saved to chat only/)).toBeNull()
    await act(async () => fail())
    expect(composer).toHaveProperty('value', 'New draft\nFirst request')
    expect(within(screen.getByLabelText('Conversation')).queryByText('First request')).toBeNull()
    expect(screen.queryByText(/Saved to chat only/)).toBeNull()
    expect(threadStoreMock.store.save).toHaveBeenCalledOnce()
  })

  it.each(['changed', 'deleted'])('recovers queued text as a draft after another tab %s the chat', async conflict => {
    let finish!: (value: string) => void
    let refuse!: () => void
    const completeAction = vi.fn<OpenAiClient['completeAction']>()
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValue('{"action":"done","summary":"Done"}')
    vi.spyOn(modelClient, 'createOpenAiClient').mockReturnValue({ completeAction })
    localStorage.setItem('webdroid-agent-settings', JSON.stringify({
      modelConfig: { apiKey: 'test', baseUrl: 'https://model.example/v1', model: 'test-model' },
    }))
    threadStoreMock.store.save.mockImplementation(async thread => {
      if (thread.task === 'Next') return new Promise<void>((_, reject) => {
        refuse = () => reject(new ThreadConflictError())
      })
    })
    if (conflict === 'changed') {
      threadStoreMock.store.load.mockImplementation(async id => createAgentThread('Updated elsewhere', { id }))
    }
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect phone' }))
    await screen.findByAltText('Android screenshot')
    const composer = screen.getByRole('textbox', { name: 'Chat message' })
    const send = (value: string) => {
      fireEvent.change(composer, { target: { value } })
      fireEvent.keyDown(composer, { key: 'Enter' })
    }
    send('First')
    await waitFor(() => expect(completeAction).toHaveBeenCalledOnce())
    send('Next')
    send('Later')
    finish('{"action":"done","summary":"Done"}')
    await waitFor(() => expect(refuse).toBeTypeOf('function'))
    if (conflict === 'changed') fireEvent.change(composer, { target: { value: 'New draft' } })
    await act(async () => refuse())
    const expected = conflict === 'changed' ? 'New draft\nNext\nLater' : 'Next\nLater'
    expect(screen.getByRole('textbox', { name: 'Chat message' })).toHaveProperty('value', expected)
    expect(screen.queryByText(/\d+ queued/)).toBeNull()
    expect(completeAction).toHaveBeenCalledOnce()
    expect(backendMock.execute).not.toHaveBeenCalled()
  })

  it('keeps the unsent chat draft through a visit to the setup wizard', () => {
    render(<App />)
    const draft = 'Find the cheapest train tomorrow'
    fireEvent.change(screen.getByRole('textbox', { name: 'Chat message' }), { target: { value: draft } })
    fireEvent.click(document.querySelector('.brand-setup-link')!)
    expect(document.querySelector('.workspace')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /skip to workspace/i }))
    expect(screen.getByRole('textbox', { name: 'Chat message' })).toHaveProperty('value', draft)
    expect(backendMock.execute).not.toHaveBeenCalled()
  })

  it('expands model settings when opened from the setup card', async () => {
    localStorage.clear()
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /configure a vision model/i }))

    await waitFor(() => expect(document.querySelector('.config-panel')).toBeTruthy())
    await waitFor(() => {
      expect(document.querySelector('details.model-details')?.hasAttribute('open')).toBe(true)
    })
  })

  it('does not expose the removed AutoGLM native prompt mode', async () => {
    render(<App />)

    await expandConfigurationPanel()
    fireEvent.click(screen.getByText('Model settings'))

    expect(screen.queryByLabelText(/prompt mode/i)).toBeNull()
    expect(screen.queryByText(/autoglm native/i)).toBeNull()
  })

  it('offers pixel and normalized JSON action protocols in model settings', async () => {
    render(<App />)

    await expandConfigurationPanel()
    fireEvent.click(screen.getByText('Model settings'))

    const protocolSelect = screen.getByLabelText(/action protocol/i)
    expect(within(protocolSelect).getByRole('option', { name: 'WebDroid JSON' })).toBeTruthy()
    expect(
      within(protocolSelect).getByRole('option', {
        name: 'WebDroid Normalized JSON (0-1000)',
      }),
    ).toBeTruthy()
  })

  it('labels sensitive action confirmation by its full action scope', async () => {
    render(<App />)
    await expandConfigurationPanel()

    const configPanel = document.querySelector('.config-panel') as HTMLElement
    expect(within(configPanel).getByLabelText(/confirm sensitive actions/i)).toBeTruthy()
    expect(within(configPanel).getByLabelText(/unrestricted mode/i)).toBeTruthy()
    expect(within(configPanel).queryByLabelText(/confirm sensitive taps/i)).toBeNull()
    expect(screen.queryByRole('dialog', { name: /toolbox/i })).toBeNull()
  })

  it('collapses model settings behind the current model name', async () => {
    render(<App />)
    await expandConfigurationPanel()

    const configPanel = document.querySelector('.config-panel') as HTMLElement
    const modelSection = within(configPanel).getByRole('region', { name: /^model$/i })
    // ponytail: badge renders `model·status` as sibling text nodes; regex matches the concatenated content.
    expect(within(modelSection).getByText(/gpt-5\.5/)).toBeTruthy()
    const detailsToggle = screen.getByText('Model settings')
    const details = detailsToggle.closest('details')

    expect(details).toBeTruthy()
    expect(details?.hasAttribute('open')).toBe(false)
  })

  it('toggles API key visibility in model settings', async () => {
    render(<App />)

    await expandConfigurationPanel()
    fireEvent.click(screen.getByText('Model settings'))
    const apiKeyInput = screen.getByLabelText(/^api key$/i) as HTMLInputElement

    expect(apiKeyInput.type).toBe('password')

    fireEvent.click(screen.getByRole('button', { name: /show api key/i }))

    expect(apiKeyInput.type).toBe('text')

    fireEvent.click(screen.getByRole('button', { name: /hide api key/i }))

    expect(apiKeyInput.type).toBe('password')
  })

  it('names visible form controls to keep browser diagnostics quiet', async () => {
    render(<App />)

    await expandConfigurationPanel()
    fireEvent.click(screen.getByText('Model settings'))

    const fields = Array.from(document.querySelectorAll('input, select, textarea'))
    expect(fields.length).toBeGreaterThan(0)
    for (const field of fields) {
      expect(field.getAttribute('id')).toBeTruthy()
      expect(field.getAttribute('name')).toBeTruthy()
    }
    expect(screen.getByLabelText(/^api key$/i).getAttribute('autocomplete')).toBe('off')
  })

  it('keeps device tools directly available in the homepage configuration panel', async () => {
    render(<App />)
    await expandConfigurationPanel()

    const configPanel = document.querySelector('.config-panel')
    expect(configPanel).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Device options')).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByRole('button', { name: /enable adb text input/i })).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByRole('button', { name: /run doctor/i })).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByRole('button', { name: /installed apps/i })).toBeTruthy()
    expect(within(configPanel as HTMLElement).getByText('Installed apps').closest('details')).toBeNull()
    expect(within(configPanel as HTMLElement).queryByText('Direct commands')).toBeNull()
    expect(screen.queryByRole('dialog', { name: /toolbox/i })).toBeNull()
    expect(screen.queryByText('Advanced/debug')).toBeNull()
    expect(document.querySelector('.log-drawer')).toBeNull()
    expect(document.querySelector('.inspect-drawer')).toBeNull()
    expect(document.querySelector('.chat-shell')).toBeTruthy()
  })

  it('places text input and virtual keys below the screenshot preview', () => {
    render(<App />)

    const phoneColumn = document.querySelector('.phone-column') as HTMLElement
    const quickControls = document.querySelector('.device-quick-controls') as HTMLElement

    expect(phoneColumn).toBeTruthy()
    expect(phoneColumn.querySelector('.phone-stage-chrome')).toBeTruthy()
    expect(phoneColumn.querySelector('.phone-stage')).toBeTruthy()
    expect(phoneColumn.children[phoneColumn.children.length - 1]).toBe(quickControls)
    expect(within(quickControls).getByLabelText(/^text$/i)).toBeTruthy()
    expect(within(quickControls).getByRole('button', { name: /run type/i })).toBeTruthy()
    expect(within(quickControls).getByRole('button', { name: /^back$/i })).toBeTruthy()
    expect(within(quickControls).getByRole('button', { name: /^home$/i })).toBeTruthy()
    expect(within(quickControls).getByRole('button', { name: /^enter$/i })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: /toolbox/i })).toBeNull()
  })

  it('treats a cancelled device picker as a choice, not an error', async () => {
    backendMock.connect.mockRejectedValueOnce(
      new DeviceBackendError('No Android ADB device was selected.', 'io', 'no-device-selected'),
    )

    render(<App />)

    await connectDeviceFromPanel()

    await waitFor(() => expect(backendMock.connect).toHaveBeenCalled())
    // Closing the picker must not paint the red banner.
    expect(screen.queryByRole('alert')).toBeNull()

    await openInspectDrawer()
    expect(screen.getAllByText('Device selection cancelled').length).toBeGreaterThan(0)
  })

  it('shows a coded device failure in the active language', async () => {
    backendMock.connect.mockRejectedValueOnce(
      new DeviceBackendError('WebUSB is not available in this browser.', 'io', 'webusb-unavailable'),
    )

    render(<App />)

    await connectDeviceFromPanel()

    // The adapter's own wording ("not available") never reaches the banner.
    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain('This browser does not support WebUSB')
  })

  it('runs text input from the screenshot preview controls', async () => {
    render(<App />)

    await connectDeviceFromPanel()
    await waitForConnectedDeviceName()

    const quickControls = document.querySelector('.device-quick-controls') as HTMLElement
    fireEvent.change(within(quickControls).getByLabelText(/^text$/i), {
      target: { value: 'hello' },
    })
    fireEvent.click(within(quickControls).getByRole('button', { name: /run type/i }))

    await waitFor(() =>
      expect(backendMock.execute).toHaveBeenCalledWith({ action: 'input_text', text: 'hello' }),
    )
  })

  it('renders homepage device tools as compact action cards', async () => {
    render(<App />)
    await expandConfigurationPanel()

    const configPanel = document.querySelector('.config-panel') as HTMLElement

    expect(configPanel.querySelector('.home-device-tool-actions')).toBeTruthy()
    expect(configPanel.querySelectorAll('.home-device-tool-button')).toHaveLength(3)
    for (const label of [
      'Enable ADB text input',
      'Run Doctor',
    ]) {
      const option = within(configPanel).getByText(label)
      expect(option.closest('.home-device-tool-title')).toBeTruthy()
      expect(option.closest('.home-device-tool-button')).toBeTruthy()
    }
    const installedApps = within(configPanel).getByText('Installed apps')
    expect(installedApps.closest('.home-device-tool-title')).toBeTruthy()
    expect(installedApps.closest('.home-device-tool-button')).toBeTruthy()
    expect(installedApps.closest('details')).toBeNull()
    expect(screen.queryByRole('dialog', { name: /toolbox/i })).toBeNull()
  })

  it('styles collapsed sections as compact tool rows with custom affordances', () => {
    expect(compactSectionCss).toContain('.compact-section > summary::marker')
    expect(compactSectionCss).toContain('.compact-section > summary::-webkit-details-marker')
    expect(compactSectionCss).toContain('.compact-section > summary::before')
    expect(compactSectionCss).toContain('.compact-section > summary::after')
    expect(compactSectionCss).toMatch(/\.compact-section > summary:hover[\s\S]*background:/)
    expect(compactSectionCss).toMatch(/\.compact-section > summary:focus-visible[\s\S]*outline:/)
    expect(compactSectionCss).toMatch(/\.compact-section\[open\] > summary::after[\s\S]*rotate/)
    expect(compactSectionCss).toContain('.compact-section .installed-app-panel')
  })

  it('keeps persistent shell controls aligned to the 8px corner system', () => {
    expect(primitivesCss).toMatch(
      /input,\s*[\r\n]+select,\s*[\r\n]+textarea\s*\{[^}]*border-radius:\s*var\(--radius-lg\)/,
    )
    expect(primitivesCss).toMatch(/[\r\n]button\s*\{[^}]*border-radius:\s*var\(--radius-lg\)/)
    expect(controlsCss).toMatch(/\.icon-button\s*\{[\s\S]*border-radius:\s*var\(--radius-lg\)/)
    expect(configPanelCss).toMatch(
      /\.config-sidebar-toggle\s*\{[\s\S]*border-radius:\s*var\(--radius-md\)/,
    )
    expect(layoutCss).toMatch(/\.config-drawer\s*\{[\s\S]*border-radius:/)
    expect(runLogCss).toMatch(/\.log-empty-state\s*\{[\s\S]*border-radius:\s*var\(--radius-lg\)/)
    expect(settingsDialogCss).toMatch(
      /\.settings-tool-search button\s*\{[\s\S]*border-radius:\s*var\(--radius-md\)/,
    )
  })

  it('styles the configuration drawer as a dense operational panel', () => {
    expect(configPanelCss).toContain('.config-section-heading')
    expect(configPanelCss).not.toContain('.config-panel-expanded::before')
    expect(configPanelCss).not.toContain('.config-sidebar-header::after')
    expect(responsiveCss).not.toContain('.config-sidebar-header::after')
    expect(configPanelCss).toMatch(
      /\.config-sidebar-header\s*\{[^}]*border-bottom:\s*1px solid var\(--border\)/,
    )
    expect(configPanelCss).toMatch(
      /\.config-sidebar-header\s*\{[\s\S]*position:\s*sticky/,
    )
    expect(configPanelCss).toMatch(
      /\.config-section-heading\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*minmax\(0,\s*min\(46%,\s*116px\)\)/,
    )
    expect(configPanelCss).toMatch(
      /\.config-section-heading > span\s*\{[\s\S]*width:\s*fit-content/,
    )
    expect(configPanelCss).toMatch(
      /\.config-section-heading > span\s*\{[\s\S]*max-width:\s*100%/,
    )
    expect(configPanelCss).toMatch(
      /\.config-panel-content\s*\{[\s\S]*gap:\s*var\(--space-5\)/,
    )

    const narrowLeftPanelCss = readMediaBlock(responsiveCss, 'max-width: 560px')
    expect(narrowLeftPanelCss).not.toContain('.config-overview-grid')
  })

  it('keeps config section status badges from overlapping in narrow sidebars', () => {
    expect(configPanelCss).toMatch(
      /\.config-section-heading\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*minmax\(0,\s*min\(46%,\s*116px\)\)/,
    )
    expect(configPanelCss).toMatch(
      /\.config-section-heading > span\s*\{[\s\S]*justify-self:\s*end/,
    )
    expect(configPanelCss).toMatch(
      /\.config-section-heading > span\s*\{[\s\S]*max-width:\s*100%/,
    )
    expect(configPanelCss).toMatch(/\.config-section-heading > span\s*\{[\s\S]*width:\s*fit-content/)

    const narrowLeftPanelCss = readMediaBlock(responsiveCss, 'max-width: 560px')
    expect(narrowLeftPanelCss).toMatch(
      /\.config-section-heading > span\s*\{[\s\S]*width:\s*100%/,
    )
    expect(narrowLeftPanelCss).not.toMatch(/\.config-section-heading > span\s*\{[\s\S]*width:\s*fit-content/)
  })

  it('gives configuration section badges semantic tones instead of one shared accent style', () => {
    expect(configPanelCss).toContain('.config-section-badge.ready')
    expect(configPanelCss).toContain('.config-section-badge.warning')
    expect(configPanelCss).toContain('.config-section-badge.neutral')
    expect(configPanelCss).toContain('.config-section-badge.count')
    expect(configPanelCss).toMatch(
      /\.config-section-badge\.ready\s*\{[\s\S]*background:\s*var\(--status-ok-bg\)/,
    )
    expect(configPanelCss).toMatch(
      /\.config-section-badge\.warning\s*\{[\s\S]*background:\s*var\(--warn-bg\)/,
    )
    expect(configPanelCss).toMatch(
      /\.config-section-badge\.neutral\s*\{[\s\S]*background:\s*var\(--status-bg\)/,
    )
    expect(configPanelCss).toMatch(
      /\.config-section-badge\.count\s*\{[\s\S]*background:\s*var\(--accent-soft\)/,
    )
  })

  it('styles setting checkboxes as switch controls', () => {
    expect(primitivesCss).toContain('.toggle input[type="checkbox"]')
    expect(primitivesCss).toMatch(/appearance:\s*none/)
    expect(primitivesCss).toMatch(/border-radius:\s*var\(--radius-full\)/)
    expect(primitivesCss).toContain('input[type="checkbox"]::before')
    expect(primitivesCss).toContain('input[type="checkbox"]:checked')
    expect(primitivesCss).toMatch(/transform:\s*translateX\(20px\)/)
  })

  it('keeps the field focus ring off checkboxes and defines the off-state thumb', () => {
    // The accent field ring used to match a switch the moment it was clicked,
    // which painted an off switch in the accent colour.
    expect(primitivesCss).toMatch(
      /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):focus,/,
    )
    expect(primitivesCss).not.toMatch(/^input:focus,\s*$/m)

    // The thumb must differ from the off-state track or the switch reads as empty.
    const thumbBlock = primitivesCss.match(
      /\.toggle input\[type="checkbox"\]::before\s*\{([^}]*)\}/,
    )
    expect(thumbBlock).toBeTruthy()
    expect(thumbBlock![1]).toMatch(/background:\s*var\(--text-soft\)/)
  })

  it('keeps drawer scrims on their own colour instead of the generic button hover fill', () => {
    // The scrims are <button>s. `button:hover:not(:disabled)` (0,2,1) out-ranks a
    // single class, so hovering one swapped the translucent overlay for an opaque
    // grey that blanked the panel underneath.
    for (const name of ['chat-history-backdrop', 'config-drawer-backdrop', 'inspect-drawer-backdrop']) {
      expect(primitivesCss).toContain(`.${name}:is(:hover, :active, :focus-visible):not(:disabled)`)
    }
    expect(primitivesCss).toMatch(
      /:is\(:hover, :active, :focus-visible\):not\(:disabled\)\s*\{[^}]*background:\s*var\(--scrim-bg\)/,
    )
    expect(readFileSync('src/styles/chat-history.css', 'utf8')).toMatch(
      /\.chat-history-backdrop\s*\{[^}]*--scrim-bg:/,
    )
    expect(layoutCss).toMatch(/\.config-drawer-backdrop\s*\{[^}]*--scrim-bg:/)
    expect(layoutCss).toMatch(/\.inspect-drawer-backdrop\s*\{[^}]*--scrim-bg:/)
  })

  it('packs run log entries to the top of a tall drawer instead of stretching them', () => {
    expect(runLogCss).toMatch(/\.log-list\s*\{[^}]*align-content:\s*start/)
  })

  it('keeps the active settings tab and screenshot buttons from turning grey on hover', () => {
    // Same specificity trap as the scrims: `button:hover:not(:disabled)` (0,2,1) and
    // `.settings-tab-button:hover:not(:disabled)` (0,3,0) beat the single-class rules.
    expect(settingsDialogCss).toMatch(
      /\.settings-tab-button\.is-active:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--accent-soft\)/,
    )
    expect(readFileSync('src/styles/phone-stage.css', 'utf8')).toMatch(
      /\.phone-screenshot-button:is\(:hover, :active\):not\(:disabled\)\s*\{[^}]*background:\s*transparent/,
    )
    expect(runLogCss).toMatch(
      /\.log-screenshot-button:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--phone-screen\)/,
    )
  })

  it('truncates only the model name in the config heading badge', () => {
    const modelPanelCss = readFileSync('src/styles/model-panel.css', 'utf8')

    // The shared heading caps the badge at 116px and clips its end; the model heading
    // overrides that so a long name cannot push the Ready/Setup word out.
    expect(modelPanelCss).toMatch(
      /\.config-section-heading\.config-section-heading--model\s*\{[^}]*grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)/,
    )
    expect(modelPanelCss).toMatch(/\.config-section-badge-name\s*\{[^}]*text-overflow:\s*ellipsis/)
    expect(modelPanelCss).toMatch(
      /\.config-section-badge-sep,\s*\.config-section-badge-status\s*\{[^}]*flex:\s*0\s+0\s+auto/,
    )
  })

  it('keeps the whole tap coordinate readable in the screenshot draft bar', () => {
    const phoneStageCss = readFileSync('src/styles/phone-stage.css', 'utf8')

    // The label is how the user verifies the coordinate before running it; an
    // ellipsis cut the y value off and, on a phone, broke it one char per line.
    const draftLabel = phoneStageCss.match(/\.screenshot-command-draft span \{([^}]*)\}/)
    expect(draftLabel).toBeTruthy()
    expect(draftLabel![1]).not.toMatch(/text-overflow:\s*ellipsis/)
    expect(draftLabel![1]).not.toMatch(/white-space:\s*nowrap/)

    expect(phoneStageCss).toMatch(
      /\.screenshot-command-draft\s*\{[^}]*grid-template-areas:\s*"label label"/,
    )
    expect(phoneStageCss).toMatch(/\.screenshot-command-draft button svg \{\s*display:\s*none/)
  })

  it('keeps a disabled primary button label readable on the pale fill', () => {
    // White text on the light theme's --primary-muted (#86efac) is 1.4:1, and the
    // global 45% wash left it at 1.97:1, so the label vanished.
    const themeCss = readFileSync('src/styles/theme.css', 'utf8')
    const disabledPrimary = primitivesCss.match(/button\.primary:disabled \{([^}]*)\}/)
    expect(disabledPrimary).toBeTruthy()
    expect(disabledPrimary![1]).toMatch(/color:\s*var\(--on-primary-muted\)/)
    expect(disabledPrimary![1]).toMatch(/opacity:\s*1/)
    expect(themeCss).toMatch(/--on-primary-muted:\s*#14532d/)
    expect(themeCss).toMatch(/--on-primary-muted:\s*#0a0a0a/)
  })

  it('stacks the run log thumbnail under the text on narrow screens', () => {
    // Side by side, the 106px thumbnail left ~100px for the text and broke code
    // blocks into one word per line.
    expect(runLogCss).toMatch(
      /@media \(max-width: 560px\)[\s\S]*\.log-entry-body\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    )
  })

  it('keeps a locked setup step readable and the brand heading available on mobile', () => {
    const setupHomeCss = readFileSync('src/styles/setup-home.css', 'utf8')
    // The global `button:disabled { opacity: .45 }` would drop the copy to ~2:1.
    expect(setupHomeCss).toMatch(/\.setup-home-step:disabled\s*\{[^}]*opacity:\s*1/)

    // The English locked-step sentence overflowed a 320px screen as one nowrap line.
    const mobileSetupCss = readMediaBlock(setupHomeCss, 'max-width: 720px')
    expect(mobileSetupCss).toMatch(/\.setup-home-step-tail\s*\{[^}]*white-space:\s*normal/)

    // display:none removes the page's only <h1> from the accessibility tree.
    expect(responsiveCss).not.toMatch(/\.topbar-brand h1\s*\{\s*display:\s*none/)
    expect(responsiveCss).toMatch(/\.topbar-brand h1\s*\{[^}]*clip:\s*rect/)
  })

  it('keeps installed-app search and launch rows usable on narrow screens', () => {
    const narrowInstalledAppsCss = readMediaBlock(installedAppsCss, 'max-width: 520px')

    expect(installedAppsCss).toContain('.installed-app-dialog-page')
    expect(installedAppsCss).toContain('.installed-app-dialog-panel')
    expect(installedAppsCss).toMatch(
      /\.installed-app-dialog-panel\s*\{[\s\S]*width:\s*min\(92vw,\s*600px\)/,
    )
    expect(installedAppsCss).toMatch(/\.search-field\s*\{[\s\S]*width:\s*100%/)
    expect(installedAppsCss).toMatch(
      /\.search-field > span:last-child\s*\{[\s\S]*width:\s*100%/,
    )
    expect(narrowInstalledAppsCss).toMatch(
      /\.installed-app-row\s*\{[\s\S]*grid-template-columns:\s*1fr/,
    )
    expect(narrowInstalledAppsCss).toMatch(/\.installed-app-row button\s*\{[\s\S]*width:\s*100%/)
    expect(installedAppsCss).toContain('.search-clear-button')
    expect(installedAppsCss).toContain('.installed-app-empty')
  })

  it('keeps action tool toggles compact and usable in settings', () => {
    expect(settingsDialogCss).toContain('.settings-tool-availability')
    expect(settingsDialogCss).toContain('.settings-tool-summary')
    expect(settingsDialogCss).toContain('.settings-tool-search')
    expect(settingsDialogCss).toContain('.settings-tool-filters')
    expect(settingsDialogCss).toContain('.settings-tool-list')
    expect(settingsDialogCss).toContain('.settings-tool-row')
    expect(settingsDialogCss).toContain('border-radius: var(--radius-md)')
    expect(settingsDialogCss).toMatch(
      /\.settings-tool-row\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*auto/,
    )
    expect(settingsDialogCss).toMatch(
      /\.settings-tool-summary\s*\{[\s\S]*margin-left:\s*auto/,
    )
  })

  it('matches the AMC settings shell and sidebar treatment', () => {
    expect(settingsDialogCss).toMatch(
      /\.settings-panel\s*\{[\s\S]*height:\s*min\(85dvh,\s*780px\)/,
    )
    expect(settingsDialogCss).toMatch(
      /\.settings-panel\s*\{[\s\S]*width:\s*min\(90vw,\s*1080px\)/,
    )
    expect(settingsDialogCss).toMatch(
      /\.settings-sidebar\s*\{[\s\S]*flex:\s*0 0 240px/,
    )
    expect(settingsDialogCss).toMatch(
      /\.settings-tab-button\.is-active\s*\{[\s\S]*background:\s*var\(--surface-muted\)/,
    )
    expect(settingsDialogCss).not.toContain('box-shadow: inset 3px 0 0 var(--accent)')
    expect(settingsDialogCss).not.toContain('box-shadow: inset 0 -2px 0 var(--accent)')
    expect(settingsDialogCss).not.toContain(
      'border-top: 1px solid color-mix(in srgb, var(--border) 65%, transparent);',
    )
    expect(settingsDialogCss).not.toContain(
      'border-left: 1px solid color-mix(in srgb, var(--border) 70%, transparent);',
    )
  })

  it('opens the configuration and inspect drawers from the setup page', async () => {
    // The shared beforeEach enters the workspace; this case needs the setup page.
    localStorage.clear()
    render(<App />)

    // Both drawers only render inside the workspace branch. Their top-bar buttons used
    // to flip aria-expanded with nothing appearing, which also made Escape a no-op.
    expect(document.querySelector('.setup-home')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /open configuration/i }))
    expect(await screen.findByRole('dialog', { name: /device & model/i })).toBeTruthy()
    expect(document.querySelector('.setup-home')).toBeNull()

    // The drawer has its own close button too, so address the top-bar toggle by class.
    const inspectToggle = () => document.querySelector('.topbar-icon') as HTMLButtonElement
    fireEvent.click(inspectToggle())
    expect(document.querySelector('.inspect-drawer')).toBeTruthy()
    expect(inspectToggle().getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(inspectToggle())
    expect(document.querySelector('.inspect-drawer')).toBeNull()
    expect(inspectToggle().getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps device connection actions unavailable when the browser lacks WebUSB', async () => {
    webUsbMock.supported = false
    localStorage.setItem('webdroid-setup-dismissed', '0')
    render(<App />)

    expect(screen.getByText(/does not support WebUSB|不支持 WebUSB/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /skip to workspace/i }))
    expect(screen.getByText(/does not support WebUSB|不支持 WebUSB/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /connect phone|连接手机/i })).toBeNull()

    await expandConfigurationPanel()
    const config = await screen.findByRole('dialog', { name: /device & model/i })
    expect(within(config).getByRole('button', { name: /^connect$|^连接$/i })).toHaveProperty('disabled', true)
  })

  it('opens settings with repository stats from the top right', async () => {
    render(<App />)

    expect(screen.queryByRole('button', { name: /^about$/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /settings/i }))

    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    expect(settingsDialog).toBeTruthy()
    expect((within(settingsDialog).getByLabelText(/max steps/i) as HTMLInputElement).value).toBe('150')
    expect(within(settingsDialog).queryByLabelText(/memory/i)).toBeNull()
    expect(within(settingsDialog).queryByLabelText(/dim screen during auto control/i)).toBeNull()
    await expandConfigurationPanel()
    const configPanel = document.querySelector('.config-panel') as HTMLElement
    const screenBlackoutToggle = within(configPanel).getByLabelText(
      /dim screen during auto control/i,
    ) as HTMLInputElement
    expect(screenBlackoutToggle.checked).toBe(false)
    const memoryToggle = within(configPanel).getByLabelText(/memory/i) as HTMLInputElement
    expect(memoryToggle.checked).toBe(false)
    fireEvent.click(memoryToggle)
    expect(memoryToggle.checked).toBe(true)
    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      expect.stringContaining('"memoryEnabled":true'),
    )
    fireEvent.click(screenBlackoutToggle)
    expect(screenBlackoutToggle.checked).toBe(true)
    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      expect.stringContaining('"screenBlackoutDuringAutoControl":true'),
    )

    // Configuration and settings are mutually exclusive top-level surfaces now;
    // close the drawer and reopen settings to continue with the project tab.
    fireEvent.click(within(configPanel).getByRole('button', { name: /close configuration/i }))
    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const reopenedSettings = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(reopenedSettings, /project/i)
    expect(screen.getByRole('link', { name: /github repository/i }).getAttribute('href')).toBe(
      'https://github.com/yeahhe365/WebDroid-Agent',
    )
    expect(await screen.findByText('123')).toBeTruthy()
    expect(screen.getByText('45')).toBeTruthy()
    expect(screen.getByText('6')).toBeTruthy()
    selectSettingsTab(reopenedSettings, /data management/i)
    expect(await screen.findByText('5 MB of 64 MB')).toBeTruthy()
    const cacheMeter = screen.getByLabelText(/local cache usage/i)
    expect(cacheMeter.getAttribute('value')).toBe(String(5 * 1024 * 1024))
    expect(cacheMeter.getAttribute('max')).toBe(String(64 * 1024 * 1024))
  })

  it('filters tools in both languages and only opens a unique match on explicit Enter', async () => {
    await import('./components/Studio')
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    const dialog = await screen.findByRole('dialog', { name: 'Tools' })
    const input = within(dialog).getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'no-match' } })
    expect(within(dialog).getByRole('status').textContent).toContain('No tools found')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(dialog.querySelectorAll('[data-tool]')).toHaveLength(13)
    fireEvent.change(input, { target: { value: '  Task ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(dialog.getAttribute('data-page')).toBe('home')
    fireEvent.change(input, { target: { value: '语音' } })
    expect(dialog.querySelectorAll('[data-tool]')).toHaveLength(1)
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(dialog.getAttribute('data-page')).toBe('home')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(dialog.getAttribute('data-page')).toBe('voice')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tools' }))
    expect(within(dialog).getByRole('searchbox')).toHaveProperty('value', '语音')
    expect(backendMock.execute).not.toHaveBeenCalled()
  })

  it('opens all tool categories and returns a reviewed voice request to the draft', async () => {
    await import('./components/Studio')
    render(<App />)
    const button = screen.getByRole('button', { name: 'Tools' })
    button.focus()
    fireEvent.click(button)
    const dialog = await screen.findByRole('dialog', { name: 'Tools' })
    expect([...dialog.querySelectorAll('[data-tool]')].map(el => el.getAttribute('data-tool'))).toEqual([
      'routes', 'plans', 'queue', 'ask', 'voice', 'devices', 'results', 'replay', 'skills',
      'memory', 'knowledge', 'models', 'usage',
    ])
    fireEvent.click(within(dialog).getByRole('button', { name: /Voice control/ }))
    const field = within(dialog).getByRole('textbox', { name: 'Request' })
    fireEvent.change(field, { target: { value: 'Show available storage' } })
    expect((within(dialog).getByRole('button', { name: 'Confirm and send' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Append to draft' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByDisplayValue('Show available storage')).toBeTruthy()
    expect(backendMock.execute).not.toHaveBeenCalled()
  })

  it('allows large max steps before displaying and persisting settings', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))

    const maxStepsInput = await screen.findByLabelText(/max steps/i) as HTMLInputElement
    fireEvent.change(maxStepsInput, { target: { value: '500' } })
    fireEvent.blur(maxStepsInput)

    expect(maxStepsInput.value).toBe('500')
    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      expect.stringContaining('"maxSteps":500'),
    )
  })

  it('toggles task notifications from settings after browser permission is granted', async () => {
    const requestPermission = vi.fn(async () => 'granted' as NotificationPermission)
    class MockNotification {
      static permission: NotificationPermission = 'default'
      static requestPermission = requestPermission
    }
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: MockNotification,
    })

    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))

    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    const taskNotificationsToggle = within(settingsDialog).getByLabelText(
      /task notifications/i,
    ) as HTMLInputElement

    expect(taskNotificationsToggle.checked).toBe(false)

    fireEvent.click(taskNotificationsToggle)

    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(taskNotificationsToggle.checked).toBe(true))
    await waitFor(() =>
      expect(localStorage.setItem).toHaveBeenLastCalledWith(
        'webdroid-agent-settings',
        expect.stringContaining('"taskNotificationsEnabled":true'),
      ),
    )

    fireEvent.click(taskNotificationsToggle)

    expect(taskNotificationsToggle.checked).toBe(false)
    await waitFor(() =>
      expect(localStorage.setItem).toHaveBeenLastCalledWith(
        'webdroid-agent-settings',
        expect.stringContaining('"taskNotificationsEnabled":false'),
      ),
    )
  })

  it('persists manually disabled action tools from settings', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /resources/i)

    const tapTool = within(settingsDialog).getByLabelText(/^toggle tap$/i) as HTMLInputElement
    expect(tapTool.checked).toBe(true)

    fireEvent.click(tapTool)

    expect(tapTool.checked).toBe(false)
    expect(
      within(tapTool.closest('.settings-tool-row') as HTMLElement).getByText('Disabled'),
    ).toBeTruthy()
    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      expect.stringContaining('"disabledActionTools":["tap"]'),
    )
  })

  it('shows the screenshot recall tool as a toggleable action tool', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /resources/i)

    const toolSearch = within(settingsDialog).getByLabelText(/search action tools/i)
    fireEvent.change(toolSearch, { target: { value: 'screenshot' } })

    expect(within(settingsDialog).getByText('View screenshot')).toBeTruthy()
    expect(within(settingsDialog).getByText('view_screenshot')).toBeTruthy()

    const recallTool = within(settingsDialog).getByLabelText(/toggle view screenshot/i)
    fireEvent.click(recallTool)

    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      expect.stringContaining('"disabledActionTools":["view_screenshot"]'),
    )
  })

  it('filters action tools by enabled and disabled state', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /resources/i)

    fireEvent.click(within(settingsDialog).getByRole('button', { name: /^disabled$/i }))
    expect(within(settingsDialog).getByText('No disabled tools.')).toBeTruthy()

    fireEvent.click(within(settingsDialog).getByRole('button', { name: /^all$/i }))
    fireEvent.click(within(settingsDialog).getByLabelText(/^toggle tap$/i))
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /^disabled$/i }))

    expect(within(settingsDialog).getByText('Tap')).toBeTruthy()
    expect(within(settingsDialog).getByText('tap')).toBeTruthy()
    expect(within(settingsDialog).queryByText('Launch')).toBeNull()

    fireEvent.click(within(settingsDialog).getByRole('button', { name: /^enabled$/i }))

    expect(within(settingsDialog).queryByText('Tap')).toBeNull()
    expect(within(settingsDialog).getByText('Launch')).toBeTruthy()
    expect(within(settingsDialog).getByText('21/22 enabled')).toBeTruthy()
  })

  it('searches action tool toggles in settings', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /resources/i)

    const toolSearch = within(settingsDialog).getByLabelText(/search action tools/i)
    fireEvent.change(toolSearch, { target: { value: 'url' } })

    expect(within(settingsDialog).getByText('Open URL')).toBeTruthy()
    expect(within(settingsDialog).getByText('open_url')).toBeTruthy()
    expect(within(settingsDialog).queryByText('Tap')).toBeNull()

    fireEvent.change(toolSearch, { target: { value: 'zzzz' } })
    expect(within(settingsDialog).getByText('No tools match "zzzz"')).toBeTruthy()

    fireEvent.click(within(settingsDialog).getByRole('button', { name: /clear tool search/i }))
    expect((toolSearch as HTMLInputElement).value).toBe('')
    expect(within(settingsDialog).getByText('Tap')).toBeTruthy()
  })

  it('shows an unavailable local cache state when storage estimates are unsupported', async () => {
    Object.defineProperty(globalThis.navigator, 'storage', {
      configurable: true,
      value: undefined,
    })

    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /data management/i)

    expect(await screen.findByText('Unavailable in this browser')).toBeTruthy()
  })

  it('retries repository stats after settings reopen if the first request was canceled', async () => {
    let resolveFirstRequest: (value: Response) => void = () => {}
    const firstRequest = new Promise<Response>((resolve) => {
      resolveFirstRequest = resolve
    })
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => firstRequest)
      .mockImplementation(async () =>
        jsonResponse({
          stargazers_count: 123,
          forks_count: 45,
          open_issues_count: 6,
        }),
      )
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: fetchMock,
    })

    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    expect(await screen.findByRole('dialog', { name: /settings/i })).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: /close settings/i }))

    resolveFirstRequest(
      jsonResponse({
        stargazers_count: 999,
        forks_count: 999,
        open_issues_count: 999,
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /project/i)

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('123')).toBeTruthy()
    expect(screen.getByText('45')).toBeTruthy()
    expect(screen.getByText('6')).toBeTruthy()
  })

  it('changes and persists the theme mode from settings', async () => {
    render(<App />)

    expect(document.documentElement.dataset.theme).toBe('system')
    expect(screen.queryByRole('button', { name: /theme:/i })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))

    const themeSelect = await screen.findByLabelText(/theme/i)
    fireEvent.change(themeSelect, { target: { value: 'light' } })
    expect(document.documentElement.dataset.theme).toBe('light')

    fireEvent.change(themeSelect, { target: { value: 'dark' } })
    expect(document.documentElement.dataset.theme).toBe('dark')

    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      expect.stringContaining('"themeMode":"dark"'),
    )
  })

  it('tracks system dark mode only while the theme is set to system', async () => {
    mockSystemColorScheme(true)

    render(<App />)

    expect(document.documentElement.dataset.theme).toBe('system')
    expect(document.documentElement.dataset.systemTheme).toBe('dark')

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const themeSelect = await screen.findByLabelText(/theme/i)

    fireEvent.change(themeSelect, { target: { value: 'light' } })
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.systemTheme).toBeUndefined()

    fireEvent.change(themeSelect, { target: { value: 'system' } })
    expect(document.documentElement.dataset.theme).toBe('system')
    expect(document.documentElement.dataset.systemTheme).toBe('dark')
  })

  it('changes and persists the app language from settings', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))

    const languageSelect = await screen.findByLabelText(/language/i)
    fireEvent.change(languageSelect, { target: { value: 'zh-CN' } })

    expect(screen.getByRole('button', { name: /^设置$/i })).toBeTruthy()
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(localStorage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      expect.stringContaining('"languageMode":"zh-CN"'),
    )
  })

  it('does not reload the latest persisted thread when only the app language changes', async () => {
    const restoredThread = createAgentThread('Resume Wi-Fi settings', {
      id: 'restored-thread',
      now: 1000,
    })
    threadStoreMock.store.loadLatest.mockResolvedValue(restoredThread)

    render(<App />)

    const conversation = screen.getByLabelText('Conversation')
    expect(await within(conversation).findByText('Resume Wi-Fi settings')).toBeTruthy()
    await waitFor(() => expect(threadStoreMock.store.loadLatest).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const languageSelect = await screen.findByLabelText(/language/i)
    fireEvent.change(languageSelect, { target: { value: 'zh-CN' } })

    await settleAsyncWork()

    expect(threadStoreMock.store.loadLatest).toHaveBeenCalledTimes(1)
    expect(within(conversation).getByText('Resume Wi-Fi settings')).toBeTruthy()
  })

  it('localizes screenshot preview labels after changing language', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const languageSelect = await screen.findByLabelText(/language/i)
    fireEvent.change(languageSelect, { target: { value: 'zh-CN' } })
    fireEvent.click(screen.getByRole('button', { name: /^关闭设置$/i }))

    await connectDeviceFromPanel(/^连接$/i)

    expect(await screen.findByRole('button', { name: '打开截图：Android 截图' })).toBeTruthy()
  })

  it('never sends a valid-looking device action from a truncated model stream', async () => {
    localStorage.setItem('webdroid-agent-settings', JSON.stringify({
      modelConfig: { apiKey: 'test', baseUrl: 'https://model.example/v1', model: 'test-model' },
      streamResponses: true,
    }))
    const packet = { choices: [{ delta: { content: JSON.stringify({ action: 'home' }) } }] }
    const modelRequest = vi.fn(async () => new Response(`data: ${JSON.stringify(packet)}\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    }))
    vi.mocked(globalThis.fetch).mockImplementation(modelRequest)
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect phone' }))
    await screen.findByAltText('Android screenshot')
    const composer = screen.getByRole('textbox', { name: 'Chat message' })
    fireEvent.change(composer, { target: { value: 'Go home' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    await waitFor(() => expect(modelRequest).toHaveBeenCalledTimes(1))
    expect(await screen.findAllByText(/stream ended before completion/i)).not.toHaveLength(0)
    expect(backendMock.execute).not.toHaveBeenCalled()
    expect(modelRequest).toHaveBeenCalledTimes(1)
  })

  it('delivers a supplement to the active run and keeps the next task separate from the answer', async () => {
    let finishPlanning!: (output: string) => void
    const completeAction = vi.fn<OpenAiClient['completeAction']>()
      .mockImplementationOnce(() => new Promise((resolve) => { finishPlanning = resolve }))
      .mockResolvedValueOnce(JSON.stringify({
        action: 'interact', message: 'Which train?', options: ['Morning', 'Evening'],
      }))
      .mockResolvedValueOnce(JSON.stringify({ action: 'take_over', message: 'Choose a seat on the phone.' }))
    vi.spyOn(modelClient, 'createOpenAiClient').mockReturnValue({ completeAction })
    localStorage.setItem('webdroid-agent-settings', JSON.stringify({
      modelConfig: { apiKey: 'test', baseUrl: 'https://model.example/v1', model: 'test-model' },
    }))
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect phone' }))
    await screen.findByAltText('Android screenshot')
    const composer = screen.getByRole('textbox', { name: 'Chat message' })
    const send = (value: string) => {
      fireEvent.change(composer, { target: { value } })
      fireEvent.keyDown(composer, { key: 'Enter' })
    }
    send('Look up train options')
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Supplement this run' }))
    send('Only direct trains')
    const supplements = screen.getByRole('region', { name: 'Add to the current task' })
    expect(within(supplements).getByText('Received')).toBeTruthy()
    finishPlanning('{"action":"home"}')
    const answer = await screen.findByRole('textbox', { name: 'Your answer' })
    expect(within(supplements).getByText('Applied from step 2')).toBeTruthy()
    expect(completeAction.mock.calls[1][0].promptContext).toContain('Only direct trains')
    expect(backendMock.execute).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Morning' }))
    expect(answer).toHaveProperty('value', 'Morning')
    send('Check the battery')
    expect(screen.getByText('1 queued')).toBeTruthy()
    expect(completeAction).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(await screen.findByRole('button', { name: 'Handled' })).toBeTruthy()
    expect(completeAction).toHaveBeenCalledTimes(3)
    expect(completeAction.mock.calls[2][0].promptContext).toContain('Morning')
    expect(completeAction.mock.calls[2][0].promptContext).not.toContain('Check the battery')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
    expect(screen.queryByText('1 queued')).toBeNull()
  })

  it('keeps follow-up user messages in a continuous chat transcript', () => {
    render(<App />)

    expect(screen.queryByText('What can I help with?')).toBeNull()

    fireEvent.change(screen.getByLabelText(/chat message/i), {
      target: { value: 'Now open the Bluetooth page.' },
    })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))

    const conversation = screen.getByLabelText('Conversation')
    expect(within(conversation).getByText('Now open the Bluetooth page.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /new chat/i }))

    const emptyConversation = screen.getByLabelText('Conversation')
    expect(within(emptyConversation).queryByText('Now open the Bluetooth page.')).toBeNull()
    expect(within(emptyConversation).queryByText('What can I help with?')).toBeNull()
  })

  it('restores the latest persisted thread on startup', async () => {
    const restoredThread = createAgentThread('Resume Bluetooth settings', {
      id: 'restored-thread',
      now: 1000,
    })
    restoredThread.currentApp = 'Settings'
    restoredThread.deviceState = {
      app: 'Settings',
      packageName: 'com.android.settings',
    }
    restoredThread.lastScreenshot = {
      bytes: new Uint8Array(),
      dataUrl: 'data:image/png;base64,restored',
      screen: { width: 1080, height: 2400 },
    }
    restoredThread.deviceSnapshot = {
      currentApp: 'Settings',
      deviceState: restoredThread.deviceState,
      screenshot: restoredThread.lastScreenshot,
    }
    threadStoreMock.store.loadLatest.mockResolvedValue(restoredThread)

    render(<App />)

    const conversation = screen.getByLabelText('Conversation')

    expect(await within(conversation).findByText('Resume Bluetooth settings')).toBeTruthy()
    await waitFor(() => {
      const appStatus = document.querySelector('.current-app-status')
      expect(appStatus?.textContent?.replace(/\s+/g, ' ')).toMatch(/Current app:\s*Settings/i)
    })
    expectScreenshotSource(
      await screen.findByAltText('Android screenshot'),
      'data:image/png;base64,restored',
    )
  })

  it('persists chat updates after the thread store is ready', async () => {
    render(<App />)

    await waitFor(() => expect(threadStoreMock.store.list).toHaveBeenCalled())
    expect(threadStoreMock.store.save).not.toHaveBeenCalled()
    threadStoreMock.store.save.mockClear()

    fireEvent.change(screen.getByLabelText(/chat message/i), {
      target: { value: 'Persist this follow-up.' },
    })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() =>
      expect(threadStoreMock.store.save).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: expect.arrayContaining([
            expect.objectContaining({ role: 'user', content: 'Persist this follow-up.' }),
          ]),
        }),
      ),
    )
  })

  it('opens history, restores a selected thread, and deletes history rows', async () => {
    const latestThread = createAgentThread('Latest task', {
      id: 'thread-latest',
      now: 2000,
    })
    const olderThread = createAgentThread('Older task', {
      id: 'thread-older',
      now: 1000,
    })
    threadStoreMock.store.loadLatest.mockResolvedValue(latestThread)
    threadStoreMock.store.list.mockResolvedValue([
      {
        id: latestThread.id,
        title: latestThread.title,
        task: latestThread.task,
        status: latestThread.status,
        createdAt: latestThread.createdAt,
        updatedAt: latestThread.updatedAt,
      },
      {
        id: olderThread.id,
        title: olderThread.title,
        task: olderThread.task,
        status: olderThread.status,
        createdAt: olderThread.createdAt,
        updatedAt: olderThread.updatedAt,
      },
    ])
    threadStoreMock.store.load.mockResolvedValue(olderThread)

    render(<App />)

    const conversation = screen.getByLabelText('Conversation')
    expect(await within(conversation).findByText('Latest task')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /open history sidebar/i }))
    expect(await screen.findByRole('complementary', { name: /history/i })).toBeTruthy()
    expect(screen.getByText('Older task')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /open chat older task/i }))

    await waitFor(() => expect(threadStoreMock.store.load).toHaveBeenCalledWith('thread-older'))
    expect(within(conversation).getByText('Older task')).toBeTruthy()
    expect(within(conversation).queryByText('Latest task')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /open history sidebar/i }))
    fireEvent.click(await screen.findByRole('button', { name: /delete chat older task/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }))

    await waitFor(() => expect(threadStoreMock.store.delete).toHaveBeenCalledWith('thread-older'))
  })

  it('closes the history modal before switching to the phone workspace tab', async () => {
    const latestThread = createAgentThread('Latest task', { id: 'thread-latest', now: 2000 })
    threadStoreMock.store.loadLatest.mockResolvedValue(latestThread)
    threadStoreMock.store.list.mockResolvedValue([{
      id: latestThread.id,
      title: latestThread.title,
      task: latestThread.task,
      status: latestThread.status,
      createdAt: latestThread.createdAt,
      updatedAt: latestThread.updatedAt,
    }])
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /open history sidebar/i }))
    expect(await screen.findByRole('complementary', { name: /history/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^screen$|^屏幕$/i }))

    await waitFor(() => expect(screen.queryByRole('complementary', { name: /history/i })).toBeNull())
    expect(screen.getByRole('button', { name: /^screen$|^屏幕$/i }).getAttribute('aria-current')).toBe('page')
  })

  it('returns focus to the composer after starting a chat from history', async () => {
    const latestThread = createAgentThread('Latest task', { id: 'thread-latest', now: 2000 })
    threadStoreMock.store.loadLatest.mockResolvedValue(latestThread)
    threadStoreMock.store.list.mockResolvedValue([{
      id: latestThread.id,
      title: latestThread.title,
      task: latestThread.task,
      status: latestThread.status,
      createdAt: latestThread.createdAt,
      updatedAt: latestThread.updatedAt,
    }])
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /open history sidebar/i }))
    const history = await screen.findByRole('complementary', { name: /history/i })
    fireEvent.click(within(history).getByRole('button', { name: /new chat/i }))

    const composer = await screen.findByRole('textbox', { name: /chat message|聊天消息/i })
    await waitFor(() => expect(document.activeElement).toBe(composer))
    expect(screen.queryByRole('complementary', { name: /history/i })).toBeNull()
  })

  it('clears saved chat history from settings and resets the active conversation', async () => {
    const latestThread = createAgentThread('Latest task', {
      id: 'thread-latest',
      now: 2000,
    })
    const olderThread = createAgentThread('Older task', {
      id: 'thread-older',
      now: 1000,
    })
    threadStoreMock.store.loadLatest.mockResolvedValue(latestThread)
    threadStoreMock.store.list.mockResolvedValue([
      {
        id: latestThread.id,
        title: latestThread.title,
        task: latestThread.task,
        status: latestThread.status,
        createdAt: latestThread.createdAt,
        updatedAt: latestThread.updatedAt,
      },
      {
        id: olderThread.id,
        title: olderThread.title,
        task: olderThread.task,
        status: olderThread.status,
        createdAt: olderThread.createdAt,
        updatedAt: olderThread.updatedAt,
      },
    ])

    render(<App />)

    const conversation = screen.getByLabelText('Conversation')
    expect(await within(conversation).findByText('Latest task')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /open history sidebar/i }))
    expect(await screen.findByText('Older task')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    selectSettingsTab(settingsDialog, /data management/i)
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /clear chat history/i }))
    fireEvent.click(await screen.findByRole('button', { name: /clear all history/i }))

    await waitFor(() => expect(threadStoreMock.store.clear).toHaveBeenCalledTimes(1))
    expect(within(conversation).queryByText('Latest task')).toBeNull()
    expect(screen.queryByText('Older task')).toBeNull()
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /close settings/i }))
    await openInspectDrawer()
    expect(screen.getAllByText('Chat history cleared').length).toBeGreaterThan(0)
  })

  it('saves a message as a template and inserts the filled text into the draft without sending', async () => {
    const thread = createAgentThread('Check trains on {{date}} and return on {{date}}')
    threadStoreMock.store.loadLatest.mockResolvedValue(thread)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: /save message as template/i }))
    const editor = await screen.findByRole('dialog', { name: 'Templates' })
    expect(within(editor).getByLabelText('Task template')).toHaveProperty('value', thread.task)
    fireEvent.change(within(editor).getByLabelText('Template name'), { target: { value: 'Round trip' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Save template' }))
    fireEvent.click(within(editor).getByRole('button', { name: 'Close templates' }))

    const composer = screen.getByRole('textbox', { name: 'Chat message' })
    fireEvent.change(composer, { target: { value: 'Direct trains only.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Templates' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use template Round trip' }))
    fireEvent.change(screen.getByLabelText('date'), { target: { value: 'Friday' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use in draft' }))
    expect(composer).toHaveProperty('value', 'Direct trains only.\nCheck trains on Friday and return on Friday')
    expect(threadStoreMock.store.save).not.toHaveBeenCalled()
  })

  it('captures and displays a screenshot immediately after connecting', async () => {
    render(<App />)

    await connectDeviceFromPanel()

    expect(await screen.findByAltText('Android screenshot')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /open screenshot for android screenshot/i }))

    expect(await screen.findByRole('dialog', { name: /android screenshot/i })).toBeTruthy()
    expect(screen.getByAltText('Expanded screenshot for Android screenshot')).toBeTruthy()
  })

  it('stops the connect flow when the initial screenshot capture fails', async () => {
    backendMock.screenshot.mockRejectedValueOnce(new Error('camera offline'))

    render(<App />)

    await connectDeviceFromPanel()

    await waitFor(() => expect(screen.getAllByText('camera offline').length).toBeGreaterThan(0))
    await settleAsyncWork()
    expect(backendMock.getInstalledApps).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh screen' }))
    expect(await screen.findByLabelText('Screenshot interaction layer')).toBeTruthy()
    expect(backendMock.connect).toHaveBeenCalledTimes(1)
  })

  it('runs device doctor checks from the homepage tools section', async () => {
    render(<App />)

    await expandConfigurationPanel()
    fireEvent.click(screen.getByText('Model settings'))
    fireEvent.change(screen.getByLabelText(/^api key$/i), {
      target: { value: 'secret' },
    })
    await connectDeviceFromPanel()
    await waitForConnectedDeviceName()

    const configPanel = document.querySelector('.config-panel') as HTMLElement
    fireEvent.click(within(configPanel).getByRole('button', { name: /run doctor/i }))

    expect(await within(configPanel).findByText('Doctor checks')).toBeTruthy()
    const doctorChecks = within(configPanel).getByLabelText('Doctor checks')
    expect(within(doctorChecks).getByText('WebUSB')).toBeTruthy()
    expect(within(doctorChecks).getByText('Screenshot')).toBeTruthy()
    expect(within(doctorChecks).getByText('Screen size')).toBeTruthy()
    expect(within(doctorChecks).getByText('Current app')).toBeTruthy()
    expect(within(doctorChecks).getByText('ADB Keyboard')).toBeTruthy()
    expect(within(doctorChecks).getByText('Model API')).toBeTruthy()
    expect(within(doctorChecks).getByText('1080x2400')).toBeTruthy()
    expect(within(doctorChecks).getByText(/package=com\.android\.chrome/)).toBeTruthy()
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://api.openai.com/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer secret' }),
      }),
    )
  })

  it('downloads, installs, and enables ADB Keyboard from the homepage tools section', async () => {
    const apkBytes = new Uint8Array([80, 75, 3, 4])
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(apkBytes))
    backendMock.getInputMethods.mockResolvedValueOnce('')

    render(<App />)

    await connectDeviceFromPanel()
    await waitForConnectedDeviceName()

    await expandConfigurationPanel()
    const configPanel = document.querySelector('.config-panel') as HTMLElement
    fireEvent.click(within(configPanel).getByRole('button', { name: /enable adb text input/i }))

    await waitFor(() => expect(backendMock.installAdbKeyboard).toHaveBeenCalledTimes(1))
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/senzhk/ADBKeyBoard/8dd0b6924e45ac5565f77f13cf8e8eaf47dbb1b0/ADBKeyboard.apk',
    )
    expect(Array.from(backendMock.installAdbKeyboard.mock.calls[0][0])).toEqual([
      80,
      75,
      3,
      4,
    ])
    expect(backendMock.enableAdbKeyboard).toHaveBeenCalled()
    await openInspectDrawer()
    expect((await screen.findAllByText('ADB text input enabled')).length).toBeGreaterThan(0)
  })

  it('refreshes the displayed screenshot after a direct device action returns', async () => {
    backendMock.screenshot
      .mockResolvedValueOnce({
        bytes: new Uint8Array(),
        dataUrl: 'data:image/png;base64,before',
        screen: { width: 1080, height: 2400 },
      })
      .mockResolvedValueOnce({
        bytes: new Uint8Array(),
        dataUrl: 'data:image/png;base64,after',
        screen: { width: 1080, height: 2400 },
      })

    render(<App />)

    await connectDeviceFromPanel()
    const screenshot = await screen.findByAltText('Android screenshot')
    expectScreenshotSource(screenshot, 'data:image/png;base64,before')
    const beforeSrc = screenshot.getAttribute('src')

    const quickControls = document.querySelector('.device-quick-controls') as HTMLElement
    fireEvent.click(within(quickControls).getByRole('button', { name: /^back$/i }))

    await waitFor(() => {
      const next = screen.getByAltText('Android screenshot')
      expectScreenshotSource(next, 'data:image/png;base64,after')
      expect(next.getAttribute('src')).not.toBe(beforeSrc)
    })
  })

  it('offers a fresh read instead of letting the user tap on a stale preview after a failed refresh', async () => {
    render(<App />)
    await connectDeviceFromPanel()
    await screen.findByLabelText('Screenshot interaction layer')
    backendMock.screenshot.mockRejectedValueOnce(new Error('capture failed'))
    const quickControls = document.querySelector('.device-quick-controls') as HTMLElement
    fireEvent.click(within(quickControls).getByRole('button', { name: /^back$/i }))
    const refresh = await screen.findByRole('button', { name: 'Refresh screen' })
    expect(screen.queryByLabelText('Screenshot interaction layer')).toBeNull()
    expect(screen.getByText('Refresh the screen to enable taps and swipes.')).toBeTruthy()
    fireEvent.click(refresh)
    expect(await screen.findByLabelText('Screenshot interaction layer')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Refresh screen' })).toBeNull()
    expect(backendMock.execute).toHaveBeenCalledTimes(1)
  })

  it('runs tap actions generated by clicking the live screenshot', async () => {
    render(<App />)

    await connectDeviceFromPanel()
    expect(await screen.findByAltText('Android screenshot')).toBeTruthy()

    const layer = screen.getByLabelText('Screenshot interaction layer')
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
      bottom: 620,
      height: 600,
      left: 10,
      right: 280,
      top: 20,
      width: 270,
      x: 10,
      y: 20,
      toJSON: () => ({}),
    })

    fireEvent.pointerDown(layer, { clientX: 145, clientY: 320, pointerId: 1 })
    fireEvent.pointerUp(layer, { clientX: 145, clientY: 320, pointerId: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Run generated action' }))

    await waitFor(() =>
      expect(backendMock.execute).toHaveBeenCalledWith({ action: 'tap', x: 540, y: 1200 }),
    )
  })

  it('maps screenshot-generated actions from model pixels back to device pixels', async () => {
    backendMock.screenshot.mockResolvedValueOnce({
      bytes: new Uint8Array(),
      dataUrl: 'data:image/png;base64,raw',
      screen: { width: 1080, height: 2400 },
      modelDataUrl: 'data:image/png;base64,model',
      modelScreen: { width: 540, height: 1200 },
    })

    render(<App />)

    await connectDeviceFromPanel()
    expectScreenshotSource(
      await screen.findByAltText('Android screenshot'),
      'data:image/png;base64,model',
    )

    const layer = screen.getByLabelText('Screenshot interaction layer')
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
      bottom: 620,
      height: 600,
      left: 10,
      right: 280,
      top: 20,
      width: 270,
      x: 10,
      y: 20,
      toJSON: () => ({}),
    })

    fireEvent.pointerDown(layer, { clientX: 145, clientY: 320, pointerId: 1 })
    fireEvent.pointerUp(layer, { clientX: 145, clientY: 320, pointerId: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Run generated action' }))

    await waitFor(() => {
      expect(backendMock.execute).toHaveBeenCalledWith({ action: 'tap', x: 540, y: 1200 })
    })
  })

  it('searches installed apps and launches the selected package', async () => {
    render(<App />)

    await connectDeviceFromPanel()
    await waitForConnectedDeviceName()

    const installedAppsDialog = await openInstalledAppsDialog()
    const appSearch = await within(installedAppsDialog).findByLabelText(/app search/i)
    fireEvent.change(appSearch, { target: { value: 'gm' } })

    expect(within(installedAppsDialog).getByText('Gmail')).toBeTruthy()
    expect(within(installedAppsDialog).getByText('com.google.android.gm')).toBeTruthy()
    expect(within(installedAppsDialog).queryByText('Chrome')).toBeNull()

    fireEvent.click(within(installedAppsDialog).getByRole('button', { name: /launch gmail/i }))

    await waitFor(() =>
      expect(backendMock.execute).toHaveBeenCalledWith({
        action: 'launch',
        app: 'Gmail',
        packageName: 'com.google.android.gm',
      }),
    )
  })

  it('shows a clear no-match state for installed app search', async () => {
    render(<App />)

    await connectDeviceFromPanel()
    await waitForConnectedDeviceName()

    const installedAppsDialog = await openInstalledAppsDialog()
    const appSearch = await within(installedAppsDialog).findByLabelText(/app search/i)
    fireEvent.change(appSearch, { target: { value: 'maps' } })

    expect(within(installedAppsDialog).getByText('No apps match "maps"')).toBeTruthy()
    expect(within(installedAppsDialog).queryByText('Gmail')).toBeNull()
    expect(within(installedAppsDialog).queryByText('Chrome')).toBeNull()

    fireEvent.click(within(installedAppsDialog).getByRole('button', { name: /clear app search/i }))

    expect((appSearch as HTMLInputElement).value).toBe('')
    expect(within(installedAppsDialog).getByText('Gmail')).toBeTruthy()
    expect(within(installedAppsDialog).getByText('Chrome')).toBeTruthy()
    expect(within(installedAppsDialog).queryByRole('button', { name: /clear app search/i })).toBeNull()
  })

  it('searches installed apps by known display names when Android labels are missing', async () => {
    backendMock.getInstalledApps.mockResolvedValue([
      {
        label: 'null icon=0x0 banner=0x0',
        packageName: 'com.android.mms',
      },
      {
        label: 'null icon=0x7f0804b7 banner=0x0',
        packageName: 'com.android.contacts',
      },
      {
        label: 'Chrome',
        packageName: 'com.android.chrome',
      },
    ])

    render(<App />)

    await connectDeviceFromPanel()
    await waitForConnectedDeviceName()

    const installedAppsDialog = await openInstalledAppsDialog()
    const appSearch = await within(installedAppsDialog).findByLabelText(/app search/i)
    fireEvent.change(appSearch, { target: { value: '短信' } })

    expect(within(installedAppsDialog).getByText('短信')).toBeTruthy()
    expect(within(installedAppsDialog).getByText('com.android.mms')).toBeTruthy()
    expect(within(installedAppsDialog).queryByText(/null icon=/)).toBeNull()
    expect(within(installedAppsDialog).queryByText('Chrome')).toBeNull()

    fireEvent.click(within(installedAppsDialog).getByRole('button', { name: /launch 短信/i }))

    await waitFor(() =>
      expect(backendMock.execute).toHaveBeenCalledWith({
        action: 'launch',
        app: '短信',
        packageName: 'com.android.mms',
      }),
    )
  })

  it('collapses connected device details behind the device name', async () => {
    render(<App />)

    await connectDeviceFromPanel()

    await waitForConnectedDeviceName()
    const detailsToggle = await screen.findByText('Device details')
    const details = detailsToggle.closest('details')

    expect(details).toBeTruthy()
    expect(details?.hasAttribute('open')).toBe(false)
  })

  it('keeps the top bar horizontal at tablet-width viewports', () => {
    const tabletBreakpoint = readMediaBlock(responsiveCss, 'max-width: 1160px')

    expect(tabletBreakpoint).not.toMatch(/\.topbar\s*\{[\s\S]*?flex-direction:\s*column/)
  })

  it('uses a wrapped mobile topbar instead of absolutely positioned controls', () => {
    const mobileBreakpoint = readMediaBlock(responsiveCss, 'max-width: 620px')
    const narrowBreakpoint = readMediaBlock(responsiveCss, 'max-width: 420px')
    const smallestBreakpoint = readMediaBlock(responsiveCss, 'max-width: 339px')

    expect(mobileBreakpoint).toMatch(/\.topbar\s*\{[\s\S]*grid-template-areas:/)
    expect(mobileBreakpoint).toMatch(/\.topbar-brand\s*\{[\s\S]*grid-area:\s*brand/)
    expect(mobileBreakpoint).toMatch(/\.topbar-actions\s*\{[\s\S]*grid-area:\s*actions/)
    expect(mobileBreakpoint).toMatch(/\.command-center\s*\{[\s\S]*grid-area:\s*status/)
    expect(mobileBreakpoint).not.toMatch(/\.tutorial-button,\s*[\r\n]+\.settings-button\s*\{[\s\S]*position:\s*absolute/)
    expect(narrowBreakpoint).toMatch(/\.topbar-config \.topbar-button-label\s*\{[\s\S]*display:\s*none/)
    expect(narrowBreakpoint).toMatch(/\.studio-trigger \.topbar-button-label\s*\{[\s\S]*display:\s*inline/)
    expect(smallestBreakpoint).toMatch(/\.studio-trigger \.topbar-button-label\s*\{[\s\S]*display:\s*none/)
  })

  it('uses tabbed chat and phone panes in single-column layouts', () => {
    const singleColumnBreakpoint = readMediaBlock(responsiveCss, 'max-width: 899px')

    expect(singleColumnBreakpoint).toMatch(
      /\.workspace-mobile-tabs\s*\{[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
    )
    expect(singleColumnBreakpoint).toMatch(
      /\.workspace\.workspace-tab-phone > \.phone-column/,
    )
    expect(singleColumnBreakpoint).toMatch(
      /\.workspace\.workspace-tab-chat > \.conversation-panel/,
    )
    expect(singleColumnBreakpoint).toContain('.config-drawer')
  })

  it('keeps the empty mobile chat compact below the device preview', () => {
    const mobileBreakpoint = readMediaBlock(responsiveCss, 'max-width: 620px')
    const narrowBreakpoint = readMediaBlock(responsiveCss, 'max-width: 360px')

    expect(chatPanelCss).toMatch(/\.chat-empty-icon\s*\{[^}]*aspect-ratio:\s*1;/)
    expect(chatPanelCss).toMatch(/\.chat-empty-state strong\s*\{[\s\S]*grid-column:\s*1\s*\/\s*-1/)
    expect(chatPanelCss).not.toMatch(/@container chat \(max-width: 330px\)[\s\S]{0,180}grid-template-columns/)
    expect(mobileBreakpoint).toMatch(
      /\.chat-shell:has\(\.chat-empty-state\)\s*\{[\s\S]*min-height:\s*clamp\(320px,\s*42dvh,\s*420px\)/,
    )
    expect(mobileBreakpoint).toMatch(
      /\.chat-stream:has\(\.chat-empty-state\)\s*\{[\s\S]*padding-bottom:\s*var\(--space-4\)/,
    )
    expect(narrowBreakpoint).toMatch(/\.chat-empty-state\s*\{[\s\S]*transform:\s*none/)
    expect(narrowBreakpoint).not.toMatch(/\.chat-empty-icon\s*\{[^}]*border-radius:/)
    expect(narrowBreakpoint).toMatch(/\.chat-empty-icon\s*\{[\s\S]*height:\s*32px/)
    expect(readFileSync('src/styles/setup-home.css', 'utf8')).toMatch(/\.setup-demo img\s*\{[^}]*width:\s*min\(88px,\s*80%\)/)
    expect(layoutCss).toMatch(/\.phone-column:not\(:has\(\.device-quick-controls\.is-connected\)\) > \.phone-stage\s*\{[\s\S]*border-radius:/)
  })

  it('presents configuration as a bottom sheet on single-column layouts', () => {
    const singleColumnBreakpoint = readMediaBlock(responsiveCss, 'max-width: 899px')

    expect(singleColumnBreakpoint).toMatch(
      /\.config-drawer\s*\{[\s\S]*max-height:\s*min\(88dvh,\s*920px\)/,
    )
    expect(singleColumnBreakpoint).toMatch(
      /\.config-drawer\s*\{[\s\S]*width:\s*100%/,
    )
    expect(singleColumnBreakpoint).toMatch(
      /\.inspect-drawer\s*\{[\s\S]*max-height:\s*min\(82dvh,\s*860px\)/,
    )
  })

  it('uses a two-by-two settings nav grid on narrow screens', () => {
    const mobileSettingsCss = readMediaBlock(settingsDialogCss, 'max-width: 760px')

    expect(mobileSettingsCss).toMatch(
      /\.settings-panel\s*\{[\s\S]*flex-direction:\s*column/,
    )
    expect(mobileSettingsCss).toMatch(
      /\.settings-nav\s*\{[\s\S]*grid-template-columns:\s*repeat\(2,/,
    )
    expect(mobileSettingsCss).toMatch(/\.settings-nav\s*\{[\s\S]*overflow:\s*visible/)
    expect(mobileSettingsCss).toMatch(/\.settings-tab-button\s*\{[\s\S]*width:\s*100%/)
    expect(mobileSettingsCss).toMatch(/\.settings-nav-group\s*\{[\s\S]*display:\s*contents/)
    // The 2x2 grid is wide enough for the full tab names, so there is no abbreviated variant.
    expect(mobileSettingsCss).not.toMatch(/settings-tab-(full|compact)-label/)
    // ...but "Data management" needs two lines in a 139px cell at 320px, not an ellipsis.
    expect(mobileSettingsCss).toMatch(
      /\.settings-tab-button span\s*\{[^}]*white-space:\s*normal/,
    )
  })

  it('keeps project repository stats compact on narrow settings screens', () => {
    const narrowSettingsCss = readMediaBlock(settingsDialogCss, 'max-width: 560px')

    expect(narrowSettingsCss).toMatch(
      /\.repository-stats\s*\{[\s\S]*grid-template-columns:\s*1fr/,
    )
    expect(settingsDialogCss).toMatch(/\.repository-stats div\s*\{[\s\S]*justify-items:\s*start/)
    expect(settingsDialogCss).toMatch(/\.repository-stats strong\s*\{[\s\S]*font-size:\s*var\(--text-3xl\)/)
  })

  it('gives resource JSON editors more reading room on narrow settings screens', () => {
    expect(settingsDialogCss).toMatch(
      /\.settings-resource-management textarea\s*\{[\s\S]*min-height:\s*140px/,
    )
  })

  it('keeps settings tab accessible names free of compact-label duplication', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))

    const settingsDialog = await screen.findByRole('dialog', { name: /settings/i })
    const tabs = within(settingsDialog).getAllByRole('tab')

    expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual([
      'Preferences',
      'Resources',
      'Data management',
      'Project',
    ])
    expect(within(settingsDialog).getByRole('tab', { name: 'Preferences' })).toBeTruthy()
    expect(within(settingsDialog).queryByRole('tab', { name: /preferences.*prefs/i })).toBeNull()
    expect(within(settingsDialog).queryByRole('tab', { name: /data management.*data/i })).toBeNull()
  })

  it('does not show the connection idle status in the top bar', () => {
    render(<App />)

    expect(screen.queryByText('idle')).toBeNull()
  })

  it('does not show the browser-based agent eyebrow in the top bar', () => {
    render(<App />)

    expect(screen.queryByText(/browser-based android agent/i)).toBeNull()
  })

  it('shows the device dock before ADB is connected', () => {
    const { container } = render(<App />)

    expect(container.querySelector('.phone-stage')).toBeTruthy()
    expect(container.querySelector('.device-dock')).toBeTruthy()
    expect(container.querySelector('.phone-frame')).toBeNull()
  })

  it('focuses the chat composer from the global focus shortcut', () => {
    render(<App />)

    const composer = screen.getByRole('textbox', { name: /chat message/i })
    composer.blur()
    expect(document.activeElement).not.toBe(composer)

    fireEvent.keyDown(window, { ctrlKey: true, key: 'k' })

    expect(document.activeElement).toBe(composer)
  })

  it('toggles the configuration drawer and inspect drawer from shortcuts', () => {
    render(<App />)

    expect(document.querySelector('.config-panel')).toBeNull()

    fireEvent.keyDown(window, { ctrlKey: true, key: 'b' })
    expect(document.querySelector('.config-panel')).toBeTruthy()

    fireEvent.keyDown(window, { ctrlKey: true, key: 'b' })
    expect(document.querySelector('.config-panel')).toBeNull()

    expect(document.querySelector('.inspect-drawer')).toBeNull()
    fireEvent.keyDown(window, { ctrlKey: true, key: 'j' })
    expect(document.querySelector('.inspect-drawer')).toBeTruthy()
    fireEvent.keyDown(window, { ctrlKey: true, key: 'j' })
    expect(document.querySelector('.inspect-drawer')).toBeNull()
  })

  it('resizes the workspace panes with the split divider', () => {
    render(<App />)

    const handle = screen.getByRole('separator', { name: /resize panes/i })
    expect(handle.getAttribute('aria-valuenow')).toBe('52')

    fireEvent.keyDown(handle, { key: 'ArrowRight' })

    expect(Number(handle.getAttribute('aria-valuenow'))).toBeGreaterThan(52)
    expect(document.querySelector('.workspace')?.getAttribute('style')).toContain(
      '--workspace-split',
    )
  })
})
