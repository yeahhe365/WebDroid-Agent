// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStep } from '../lib/agent'
import { APP_COPY } from '../lib/appCopy'
import { PhoneStage } from './PhoneStage'

const phoneStageCss = readFileSync('src/styles/phone-stage.css', 'utf8')
const responsiveCss = readFileSync('src/styles/responsive.css', 'utf8')
const layoutCss = readFileSync('src/styles/layout.css', 'utf8')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function createPendingStep(overrides: Partial<AgentStep> = {}): AgentStep {
  const action = { action: 'tap', x: 250, y: 500 } as const
  return {
    index: 1,
    screenshot: {
      dataUrl: 'data:image/png;base64,device',
      modelDataUrl: 'data:image/png;base64,model',
      modelScreen: { width: 500, height: 1000 },
      screen: { width: 1000, height: 2000 },
    },
    currentApp: 'Chrome',
    deviceState: { app: 'Chrome' },
    modelOutput: JSON.stringify(action),
    action,
    executionAction: { action: 'tap', x: 500, y: 1000 },
    preview: 'tap (250, 500)',
    timing: {
      captureMs: 1,
      currentAppMs: 1,
      modelMs: 1,
      parseMs: 1,
      totalMs: 4,
    },
    ...overrides,
  }
}

function renderInteractiveStage() {
  const props = {
    copy: APP_COPY['en-US'],
    displayedScreenshot: {
      dataUrl: 'data:image/png;base64,model',
      screen: { width: 500, height: 1000 },
    },
    deviceConnected: true,
    pendingStep: null,
    onRunInteractiveAction: vi.fn(),
  }
  const { rerender } = render(<PhoneStage {...props} />)
  const layer = screen.getByLabelText('Screenshot interaction layer')
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 250, 500))
  const point = { clientX: 125, clientY: 250, pointerId: 1 }
  return { props, rerender, layer, point }
}

describe('PhoneStage', () => {
  it('shows the device dock before a screenshot exists', () => {
    const { container } = render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={null}
        onConnectDevice={() => {}}
        pendingStep={null}
      />,
    )

    expect(screen.getByLabelText('Connect Android device')).toBeTruthy()
    expect(container.querySelector('.device-dock')).toBeTruthy()
    expect(container.querySelector('.phone-frame')).toBeNull()
    expect(screen.getByText('Bring your phone into the console')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^connect device$/i })).toBeTruthy()
    expect(screen.queryByLabelText('Screenshot zoom controls')).toBeNull()
  })

  it('shows a connecting state while the device is connecting', () => {
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={null}
        pendingStep={null}
        busyTask={{ id: 'connect-device', label: 'Connect device', startedAt: 0 }}
      />,
    )

    const dock = document.querySelector('.device-dock') as HTMLElement
    expect(screen.getByLabelText('Connecting…')).toBeTruthy()
    expect(dock.getAttribute('aria-busy')).toBe('true')
    expect(dock.querySelector('.spin')).toBeTruthy()
    expect(screen.queryByText('Connect and capture to show the live screen here')).toBeNull()
  })

  it('shows a capturing state while the screen is being captured', () => {
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={null}
        pendingStep={null}
        busyTask={{ id: 'capture-screen', label: 'Capture screen', startedAt: 0 }}
      />,
    )

    expect(screen.getByLabelText('Capturing screen…')).toBeTruthy()
    expect(document.querySelector('.device-dock')?.getAttribute('aria-busy')).toBe('true')
  })

  it('shows a disconnecting state while the device is disconnecting', () => {
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={null}
        pendingStep={null}
        busyTask={{ id: 'disconnect-device', label: 'Disconnect device', startedAt: 0 }}
      />,
    )

    expect(screen.getByLabelText('Disconnecting…')).toBeTruthy()
  })

  it('shows a connected-waiting state when the device is connected but no screenshot exists', () => {
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={null}
        pendingStep={null}
        deviceConnected
      />,
    )

    const placeholder = document.querySelector('.phone-screen-placeholder') as HTMLElement
    expect(screen.getByLabelText('Device connected')).toBeTruthy()
    expect(placeholder.getAttribute('aria-busy')).toBeNull()
    expect(placeholder.querySelector('.spin')).toBeNull()
    expect(screen.getByText('Connect and capture to show the live screen here')).toBeTruthy()
  })

  it('keeps the capturing state when a capture-screen busy task is in flight even when the device is connected', () => {
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={null}
        pendingStep={null}
        busyTask={{ id: 'capture-screen', label: 'Capture screen', startedAt: 0 }}
        deviceConnected
      />,
    )

    expect(screen.getByLabelText('Capturing screen…')).toBeTruthy()
    expect(
      document.querySelector('.phone-screen-placeholder')?.getAttribute('aria-busy'),
    ).toBe('true')
  })

  it('shows the idle dock requirement without a busy spinner', () => {
    render(
      <PhoneStage copy={APP_COPY['en-US']} displayedScreenshot={null} pendingStep={null} />,
    )

    const dock = document.querySelector('.device-dock') as HTMLElement
    expect(screen.getByLabelText('Connect Android device')).toBeTruthy()
    expect(dock.getAttribute('aria-busy')).toBeNull()
    expect(dock.querySelector('.spin')).toBeNull()
    expect(screen.getByText('Requires Chrome / Edge with USB debugging enabled.')).toBeTruthy()
  })

  it('offers a connect CTA on the idle disconnected phone preview', () => {
    const onConnectDevice = vi.fn()
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={null}
        onConnectDevice={onConnectDevice}
        pendingStep={null}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /^connect device$/i }))
    expect(onConnectDevice).toHaveBeenCalledTimes(1)
  })

  it('creates a tap action from a screenshot click', () => {
    const onRunInteractiveAction = vi.fn()
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1080, height: 2400 },
        }}
        onRunInteractiveAction={onRunInteractiveAction}
        pendingStep={null}
      />,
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

    expect(screen.getByText('tap (540, 1200)')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Run generated action' }))

    expect(onRunInteractiveAction).toHaveBeenCalledWith({ action: 'tap', x: 540, y: 1200 })
    expect(screen.queryByRole('button', { name: 'Run generated action' })).toBeNull()
    expect(screen.queryByText('tap (540, 1200)')).toBeNull()
  })

  it('discards drafts and unfinished gestures when the frame changes', () => {
    const { props, rerender, layer, point } = renderInteractiveStage()
    const next = { ...props.displayedScreenshot, dataUrl: 'data:image/png;base64,next' }
    fireEvent.pointerDown(layer, point)
    fireEvent.pointerUp(layer, point)
    expect(screen.getByText('tap (250, 500)')).toBeTruthy()
    rerender(<PhoneStage {...props} displayedScreenshot={next} />)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
    fireEvent.pointerDown(screen.getByLabelText('Screenshot interaction layer'), point)
    rerender(<PhoneStage {...props} />)
    fireEvent.pointerUp(screen.getByLabelText('Screenshot interaction layer'), point)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
  })

  it('keeps offline screenshots viewable without sending commands or restoring old drafts', () => {
    const { props, rerender, layer, point } = renderInteractiveStage()
    fireEvent.pointerDown(layer, point)
    fireEvent.pointerUp(layer, point)
    rerender(<PhoneStage {...props} deviceConnected={false} />)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
    expect(screen.queryByLabelText('Screenshot interaction layer')).toBeNull()
    fireEvent.click(screen.getByLabelText('Open screenshot for Android screenshot'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    rerender(<PhoneStage {...props} />)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
    expect(props.onRunInteractiveAction).not.toHaveBeenCalled()
  })

  it('discards drafts when a device task starts and prevents commands until idle', () => {
    const { props, rerender, layer, point } = renderInteractiveStage()
    fireEvent.pointerDown(layer, point)
    fireEvent.pointerUp(layer, point)
    rerender(
      <PhoneStage {...props} busyTask={{ id: 'run-agent', label: 'Running', startedAt: 0 }} />,
    )
    expect(screen.queryByLabelText('Screenshot interaction layer')).toBeNull()
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
    rerender(<PhoneStage {...props} />)
    expect(screen.getByLabelText('Screenshot interaction layer')).toBeTruthy()
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
  })

  it('tracks only the initiating pointer and cancels a drag on lost capture', () => {
    const { layer, point } = renderInteractiveStage()
    const secondPoint = { clientX: 30, clientY: 20, pointerId: 2 }
    fireEvent.pointerDown(layer, point)
    fireEvent.pointerDown(layer, secondPoint)
    fireEvent.pointerUp(layer, secondPoint)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
    fireEvent.pointerUp(layer, point)
    expect(screen.getByText('tap (250, 500)')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Clear generated action'))
    fireEvent.pointerDown(layer, point)
    fireEvent.lostPointerCapture(layer, point)
    fireEvent.pointerUp(layer, point)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
  })

  it('ignores pointer events on a hidden interaction layer with no bounds', () => {
    const { layer, point } = renderInteractiveStage()
    vi.mocked(layer.getBoundingClientRect).mockReturnValue(new DOMRect())
    fireEvent.pointerDown(layer, point)
    fireEvent.pointerUp(layer, point)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
  })

  it.each([
    ['zoom', new DOMRect(0, 0, 312.5, 625)],
    ['scroll', new DOMRect(0, -100, 250, 500)],
  ] as const)('does not turn a %s during a press into a swipe', (_, nextBounds) => {
    const { layer, point } = renderInteractiveStage()
    fireEvent.pointerDown(layer, point)
    vi.mocked(layer.getBoundingClientRect).mockReturnValue(nextBounds)
    fireEvent.pointerUp(layer, point)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
    fireEvent.pointerDown(layer, point)
    fireEvent.pointerUp(layer, point)
    expect(screen.getByLabelText('Run generated action')).toBeTruthy()
  })

  it('discards a two-finger gesture instead of treating the first finger as a swipe', () => {
    const { layer, point } = renderInteractiveStage()
    const first = { ...point, pointerType: 'touch', isPrimary: true }
    const second = { ...point, pointerType: 'touch', pointerId: 2, isPrimary: false }
    fireEvent.pointerDown(layer, first)
    fireEvent.pointerDown(layer, second)
    fireEvent.pointerUp(layer, { ...second, clientX: 210 })
    fireEvent.pointerUp(layer, { ...first, clientX: 40 })
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
    fireEvent.pointerDown(layer, first)
    fireEvent.pointerUp(layer, first)
    expect(screen.getByText('tap (250, 500)')).toBeTruthy()
  })

  it('places the draft opposite the tap within a scrolled, zoomed phone viewport', () => {
    const { layer, point, props } = renderInteractiveStage()
    const viewport = layer.closest('.phone-viewport')!
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 300, 150, 200))
    for (const clientY of [480, 320]) {
      const tap = { ...point, clientY }
      fireEvent.pointerDown(layer, tap)
      fireEvent.pointerUp(layer, tap)
      const bar = screen.getByLabelText('Run generated action').closest('.screenshot-command-draft')!
      expect(bar.hasAttribute('data-above')).toBe(clientY === 480)
      expect(bar.textContent).toContain(`tap (250, ${clientY * 2})`)
    }
    expect(props.onRunInteractiveAction).not.toHaveBeenCalled()
  })

  it('ignores a stylus barrel button press', () => {
    const { layer, point } = renderInteractiveStage()
    const pen = { ...point, pointerType: 'pen', button: 2 }
    fireEvent.pointerDown(layer, pen)
    fireEvent.pointerUp(layer, pen)
    expect(screen.queryByLabelText('Run generated action')).toBeNull()
  })

  it('clamps manually generated tap coordinates to the valid screen edge', () => {
    const onRunInteractiveAction = vi.fn()
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1080, height: 2400 },
        }}
        onRunInteractiveAction={onRunInteractiveAction}
        pendingStep={null}
      />,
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

    fireEvent.pointerDown(layer, { clientX: 280, clientY: 620, pointerId: 1 })
    fireEvent.pointerUp(layer, { clientX: 280, clientY: 620, pointerId: 1 })

    expect(screen.getByText('tap (1079, 2399)')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Run generated action' }))

    expect(onRunInteractiveAction).toHaveBeenCalledWith({ action: 'tap', x: 1079, y: 2399 })
  })

  it('draws pending action markers from execution coordinates mapped back to the preview', () => {
    const { container } = render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,model',
          screen: { width: 500, height: 1000 },
        }}
        pendingStep={createPendingStep({
          action: { action: 'tap', x: 10, y: 10 },
          executionAction: { action: 'tap', x: 500, y: 1000 },
          preview: 'tap (10, 10)',
        })}
      />,
    )

    const marker = container.querySelector('.tap-marker') as HTMLElement

    expect(marker).toBeTruthy()
    expect(marker.style.left).toBe('50%')
    expect(marker.style.top).toBe('50%')
    expect(marker.getAttribute('title')).toBe('tap (500, 1000)')
  })

  it('does not draw a pending marker on a different displayed screenshot', () => {
    const { container } = render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,new',
          screen: { width: 500, height: 1000 },
        }}
        pendingStep={createPendingStep()}
      />,
    )

    expect(container.querySelector('.tap-marker')).toBeNull()
  })

  it('centers the agent cursor on the mapped tap within a letterboxed image and hides stale cursors', () => {
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 600, 500))
    const props = {
      copy: APP_COPY['en-US'],
      displayedScreenshot: {
        dataUrl: 'data:image/png;base64,model',
        screen: { width: 500, height: 1000 },
      },
      runningAgent: true,
      pendingStep: createPendingStep(),
    }
    const { rerender } = render(<PhoneStage {...props} />)
    bounds.mockRestore()
    // A 250×500 image has its center at (125, 250). The cursor origin is its 12px inset.
    expect(screen.getByTestId('agent-cursor').style.transform).toContain('translate3d(113px, 238px, 0)')
    rerender(
      <PhoneStage
        {...props}
        displayedScreenshot={{ ...props.displayedScreenshot, dataUrl: 'data:image/png;base64,next' }}
      />,
    )
    expect(screen.queryByTestId('agent-cursor')).toBeNull()
  })

  it('creates a swipe action from a screenshot drag', () => {
    const onRunInteractiveAction = vi.fn()
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1080, height: 2400 },
        }}
        onRunInteractiveAction={onRunInteractiveAction}
        pendingStep={null}
      />,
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

    fireEvent.pointerDown(layer, { clientX: 145, clientY: 520, pointerId: 1 })
    fireEvent.pointerUp(layer, { clientX: 145, clientY: 220, pointerId: 1 })

    expect(screen.getByText('swipe (540, 2000) -> (540, 800)')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Run generated action' }))

    expect(onRunInteractiveAction).toHaveBeenCalledWith({
      action: 'swipe',
      durationMs: 400,
      fromX: 540,
      fromY: 2000,
      toX: 540,
      toY: 800,
    })
  })

  it('shows a pending swipe path with direction and duration', () => {
    const { container } = render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,model',
          screen: { width: 500, height: 1000 },
        }}
        pendingStep={createPendingStep({
          action: {
            action: 'swipe',
            durationMs: 400,
            fromX: 125,
            fromY: 800,
            toX: 125,
            toY: 200,
          },
          executionAction: {
            action: 'swipe',
            durationMs: 400,
            fromX: 250,
            fromY: 1600,
            toX: 250,
            toY: 400,
          },
          preview: 'swipe (125, 800) -> (125, 200), 400ms',
        })}
      />,
    )

    expect(screen.getByLabelText('Swipe path 400 ms')).toBeTruthy()
    expect(screen.getByText('400 ms')).toBeTruthy()
    expect(container.querySelector('.swipe-path-line')).toBeTruthy()
    expect(container.querySelector('.swipe-path-arrowhead')).toBeTruthy()
  })

  it('sizes the screenshot interaction layer to the visible image, not letterboxed frame', () => {
    class MockResizeObserver {
      private readonly callback: ResizeObserverCallback

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
      }

      observe() {
        this.callback(
          [
            {
              contentRect: {
                height: 600,
                width: 270,
              },
            } as ResizeObserverEntry,
          ],
          this as ResizeObserver,
        )
      }

      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)

    const { container } = render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1080, height: 2316 },
        }}
        onRunInteractiveAction={vi.fn()}
        pendingStep={null}
      />,
    )

    const visibleLayer = container.querySelector('.screenshot-visible-layer') as HTMLElement

    expect(visibleLayer.style.left).toBe('0%')
    expect(visibleLayer.style.width).toBe('100%')
    expect(parseFloat(visibleLayer.style.top)).toBeCloseTo(1.75, 2)
    expect(parseFloat(visibleLayer.style.height)).toBeCloseTo(96.5, 1)
  })

  it('zooms and resets the middle screenshot with controls', () => {
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1080, height: 2400 },
        }}
        pendingStep={null}
      />,
    )

    const screenshotButton = screen.getByRole('button', {
      name: 'Open screenshot for Android screenshot',
    })
    const zoomSurface = screenshotButton.closest('.phone-zoom-surface') as HTMLElement

    expect(zoomSurface.getAttribute('style')).toContain('width: 100%')

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in screenshot' }))

    expect(zoomSurface.getAttribute('style')).toContain('width: 125%')
    expect(screen.getByText('125%')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Reset screenshot zoom' }))

    expect(zoomSurface.getAttribute('style')).toContain('width: 100%')
  })

  it('keeps modifier-wheel zoom inside the preview without intercepting normal scrolling', () => {
    const { layer } = renderInteractiveStage()
    expect(fireEvent.wheel(layer, { deltaY: -1, cancelable: true })).toBe(true)
    expect(screen.getByText('100%')).toBeTruthy()
    expect(fireEvent.wheel(layer, { ctrlKey: true, deltaY: -1, cancelable: true })).toBe(false)
    expect(screen.getByText('125%')).toBeTruthy()
    expect(fireEvent.wheel(layer, { metaKey: true, deltaY: 1, cancelable: true })).toBe(false)
    expect(screen.getByText('100%')).toBeTruthy()
  })

  it('fits a rotated screenshot to the horizontal stage while keeping its zoom level', () => {
    const { props, rerender, layer } = renderInteractiveStage()
    fireEvent.click(screen.getByLabelText('Zoom in screenshot'))
    const landscape = { dataUrl: 'data:image/png;base64,next', screen: { width: 1000, height: 500 } }
    rerender(<PhoneStage {...props} displayedScreenshot={landscape} />)
    expect(layer.closest('.phone-stage-landscape')).toBeTruthy()
    expect(screen.getByText('125%')).toBeTruthy()
    rerender(<PhoneStage {...props} />)
    expect(layer.closest('.phone-stage-landscape')).toBeNull()
    expect(screen.getByText('125%')).toBeTruthy()
  })

  it('fits both axes in the lightbox and consumes only vertical wheel zoom', () => {
    renderInteractiveStage()
    fireEvent.click(screen.getByLabelText('Open screenshot for Android screenshot'))
    const image = screen.getByRole('dialog').querySelector('img')!
    expect(image.style.maxWidth).toBe('100%')
    expect(fireEvent.wheel(image, { deltaX: 20, cancelable: true })).toBe(true)
    expect(image.style.height).toBe('100%')
    expect(fireEvent.wheel(image, { deltaY: -15, ctrlKey: true, cancelable: true })).toBe(false)
    expect(image.style.height).toBe('115%')
    expect(image.style.maxWidth).toBe('115%')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByText('100%')).toBeTruthy()
  })

  it('keeps zoom and fullscreen through live frames and resets both when going offline', () => {
    const { props, rerender } = renderInteractiveStage()
    fireEvent.click(screen.getByLabelText('Zoom in screenshot'))
    fireEvent.click(screen.getByLabelText('Show phone fullscreen'))
    const next = { ...props.displayedScreenshot, dataUrl: 'data:image/png;base64,next' }
    rerender(<PhoneStage {...props} displayedScreenshot={next} />)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText('125%')).toBeTruthy()
    rerender(<PhoneStage {...props} displayedScreenshot={next} deviceConnected={false} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('100%')).toBeTruthy()
    expect(document.body.style.overflow).toBe('')
  })

  it('places screenshot controls on the preview area instead of inside the phone frame', () => {
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1080, height: 2400 },
        }}
        pendingStep={null}
      />,
    )

    const controls = screen.getByLabelText('Screenshot zoom controls')

    expect(controls.closest('.phone-stage')).toBeTruthy()
    expect(controls.closest('.phone-frame')).toBeNull()
  })

  it('reveals screenshot controls only while hovering or focusing the preview area', () => {
    expect(phoneStageCss).toMatch(/\.phone-zoom-controls\s*\{[\s\S]*opacity:\s*0/)
    expect(phoneStageCss).toMatch(/\.phone-zoom-controls\s*\{[\s\S]*pointer-events:\s*none/)
    expect(phoneStageCss).toMatch(
      /\.phone-stage:is\(:hover,\s*:focus-within\)\s+\.phone-zoom-controls\s*\{[\s\S]*opacity:\s*1/,
    )
    expect(phoneStageCss).toMatch(
      /\.phone-stage:is\(:hover,\s*:focus-within\)\s+\.phone-zoom-controls\s*\{[\s\S]*pointer-events:\s*auto/,
    )
  })

  it('sizes the normal phone preview from the stage it sits in, never the viewport', () => {
    expect(phoneStageCss).toMatch(
      /\.phone-stage\s*\{[\s\S]*padding:\s*var\(--space-5\)\s+var\(--space-4\)/,
    )
    expect(phoneStageCss).toMatch(/\.phone-frame\s*\{[\s\S]*border:\s*6px solid/)
    expect(phoneStageCss).toMatch(/\.phone-frame\s*\{[\s\S]*aspect-ratio:\s*9\s*\/\s*19\.5/)

    // Fitting is the container's job. A viewport-based cap let the frame grow
    // taller than its stage, and `.phone-stage`'s `overflow: hidden` then cut
    // the bezel off the top and bottom - and, on short windows, 25px into the
    // device screen on each side.
    const frameRule = phoneStageCss.match(/\.phone-frame\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(frameRule).toContain('height: 100%')
    expect(frameRule).toContain('width: auto')
    expect(frameRule).not.toMatch(/^\s*max-height:[^;]*vh/m)
    expect(frameRule).not.toMatch(/^\s*max-width:[^;]*vh/m)

    // The width follows from the height, so a fixed width here would break the
    // 9:19.5 shape instead of resizing the phone.
    expect(frameRule).not.toMatch(/^\s*width:\s*min\(/m)
    expect(responsiveCss).not.toMatch(/\.phone-frame\s*\{/)
  })

  it('gives the preview the flexible column row instead of forcing its own height', () => {
    // A height floor on the stage made it taller than its own row, so it
    // either overlapped the quick controls below (flexible row) or pushed them
    // off-screen (auto row). The row owns the height; the stage takes what is
    // left and the phone scales into it.
    const stageRule = phoneStageCss.match(/\.phone-stage\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(stageRule).toContain('min-height: 0')
    expect(stageRule).not.toMatch(/^\s*min-height:[^;]*dvh/m)
    expect(layoutCss).toMatch(
      /\.phone-column\s*\{[\s\S]*grid-template-rows:\s*auto minmax\(0,\s*1fr\) auto/,
    )
    expect(responsiveCss).not.toMatch(/\.phone-stage\s*\{[^}]*min-height/)

    // No mode may reintroduce a floor. Running mode used to raise one to
    // min(780px, calc(100dvh - 180px)) - about 90px more than the rows below
    // the preview leave - so the panel overlapped the quick controls.
    expect(layoutCss).not.toMatch(/phone-stage[^{]*\{[^}]*min-height[^}]*dvh/)

    // The console height is pinned for every side-by-side width; the layout
    // stops being two columns below 900px. Unpinned, the columns grow with
    // their content and the quick controls end up below the fold.
    expect(layoutCss).toMatch(/@media \(min-width: 900px\) \{/)
  })

  it('fits both panes below a device warning on short screens', () => {
    // The English warning and navigation occupy 244px on a 320×568 screen,
    // or 133px at 568×320. Both the chat and its parent must be able to shrink.
    const compact = responsiveCss.split('@media (max-height: 680px) {')[1]?.split('\n}')[0] ?? ''
    const landscape = responsiveCss.split('and (max-height: 480px) {')[1]?.split('\n}')[0] ?? ''
    const floor = (block: string) => Number(block.match(/\.workspace\s*\{[^}]*min-height:\s*(\d+)px/)?.[1])
    expect(floor(compact)).toBeLessThanOrEqual(568 - 244 - 6)
    expect(compact).toMatch(/\.workspace \.chat-shell\s*\{[^}]*min-height:\s*0/)
    expect(floor(landscape)).toBeLessThanOrEqual(320 - 133 - 4)
    expect(landscape).toMatch(/\.device-quick-controls\s*\{[^}]*grid-template-columns:/)
  })

  it('never squashes the phone when the column is narrower than the phone is tall', () => {
    // Between 900px and 1099px the phone column is capped at ~380px. Sized by
    // height alone the frame kept the height it wanted and merely got clamped
    // narrower, which is a 346x818 phone - 2.36 instead of 9:19.5. The stage
    // hands the frame both dimensions so the phone shrinks instead.
    expect(phoneStageCss).toMatch(/container-type:\s*size/)
    expect(phoneStageCss).toMatch(
      /height:\s*min\(100cqh,\s*880px,\s*calc\(100cqw \* 19\.5 \/ 9\)\)/,
    )
  })

  it('keeps the empty phone preview the same size as the screenshot preview', () => {
    expect(phoneStageCss).not.toMatch(/\.phone-stage-empty\s*\{[\s\S]*min-height/)
    expect(phoneStageCss).not.toMatch(/\.phone-stage-empty\s+\.phone-frame\s*\{/)
    expect(responsiveCss).not.toMatch(/\.phone-stage-empty\s*\{[\s\S]*min-height/)
    expect(responsiveCss).not.toMatch(/\.phone-stage-empty\s+\.phone-frame\s*\{/)
  })

  it('opens the middle phone in fullscreen and exits with Escape', () => {
    render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1080, height: 2400 },
        }}
        pendingStep={null}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Show phone fullscreen' }))

    const fullscreenPhone = screen.getByRole('dialog', { name: 'Fullscreen phone preview' })
    expect(fullscreenPhone.className).toContain('phone-frame-fullscreen')
    expect(document.activeElement).toBe(screen.getByLabelText('Exit phone fullscreen'))

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: 'Fullscreen phone preview' })).toBeNull()
  })

  it('exits fullscreen when the screenshot disappears', () => {
    const { rerender } = render(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1080, height: 2400 },
        }}
        pendingStep={null}
      />,
    )

    fireEvent.click(screen.getByLabelText('Zoom in screenshot'))
    fireEvent.click(screen.getByRole('button', { name: 'Show phone fullscreen' }))
    expect(document.body.style.overflow).toBe('hidden')

    rerender(<PhoneStage copy={APP_COPY['en-US']} displayedScreenshot={null} pendingStep={null} />)

    expect(screen.queryByRole('dialog', { name: 'Fullscreen phone preview' })).toBeNull()
    expect(document.body.style.overflow).toBe('')

    rerender(
      <PhoneStage
        copy={APP_COPY['en-US']}
        displayedScreenshot={{ dataUrl: 'data:image/png;base64,next', screen: { width: 500, height: 1000 } }}
        pendingStep={null}
      />,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('100%')).toBeTruthy()
    expect(document.body.style.overflow).toBe('')
  })

  it('styles the fullscreen phone to fill the page', () => {
    expect(phoneStageCss).toMatch(/\.phone-frame-fullscreen\s*\{[\s\S]*inset:\s*0/)
    expect(phoneStageCss).toMatch(/\.phone-frame-fullscreen\s*\{[\s\S]*height:\s*100vh/)
    expect(phoneStageCss).toMatch(/\.phone-frame-fullscreen\s*\{[\s\S]*width:\s*100vw/)
    expect(phoneStageCss).toMatch(/\.phone-frame-fullscreen\s*\{[\s\S]*border-radius:\s*0/)
  })

  it('keeps fullscreen sizing stronger than responsive phone frame caps', () => {
    expect(phoneStageCss).toMatch(
      /\.phone-frame\.phone-frame-fullscreen\s*\{[\s\S]*max-height:\s*none/,
    )
  })
})
