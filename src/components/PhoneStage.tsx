import handset from '../assets/handset.svg'
import { Check, Loader2, Maximize2, Minimize2, RotateCcw, Usb, X, ZoomIn, ZoomOut } from 'lucide-react'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { DEFAULT_SWIPE_DURATION_MS, POINTER_SWIPE_THRESHOLD_PX } from '../lib/actionDefaults'
import { buildActionPreview } from '../lib/actionPreview'
import type { AgentAction } from '../lib/actionTypes'
import type { AppCopy } from '../lib/appCopy'
import type { AgentStep } from '../lib/agent'
import { mapActionCoordinates, modelScreenshotView } from '../lib/screenshot'
import { AgentCursor } from './AgentCursor'
import { ScreenshotLightbox, type ScreenshotSource } from './ScreenshotLightbox'
import type { BusyTask } from '../lib/busyTask'
import type { CursorPoint } from '../lib/cursorMotion'
import { useBodyOverflow } from '../hooks/useBodyOverflow'
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap'
import { useOverlayLayer } from '../hooks/useOverlayLayer'

export type PhoneStageProps = {
  copy: AppCopy
  displayedScreenshot: ScreenshotSource | null
  frameStale?: boolean
  onCaptureScreen?: () => void
  onConnectDevice?: () => void
  onRunInteractiveAction?: (action: AgentAction) => void
  pendingStep: AgentStep | null
  busyTask?: BusyTask | null
  runningAgent?: boolean
  deviceConnected?: boolean
}

type ScreenshotInteraction = { frame: ScreenshotSource } & (
  | { pointerId: number; x: number; y: number; rect: DOMRect }
  | { draft: AgentAction; above: boolean }
)

export function PhoneStage(props: PhoneStageProps) {
  // Keep zoom and fullscreen across normal frame updates, never across devices
  // or a transition between the live preview, history and an empty dock.
  const mode = !props.displayedScreenshot ? 'empty' : props.deviceConnected === false ? 'offline' : 'live'
  return <PhonePreview key={mode} {...props} />
}

function PhonePreview({
  copy,
  displayedScreenshot,
  frameStale = false,
  onCaptureScreen,
  onConnectDevice,
  onRunInteractiveAction,
  pendingStep,
  busyTask = null,
  runningAgent = false,
  deviceConnected,
}: PhoneStageProps) {
  const [interaction, setInteraction] = useState<ScreenshotInteraction | null>(null)
  const [zoom, setZoom] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  const screenshotLayerRef = useRef<HTMLSpanElement | null>(null)
  const stageRef = useRef<HTMLElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const fullscreenButtonRef = useRef<HTMLButtonElement | null>(null)
  const [screenshotButtonSize, setScreenshotButtonSize] = useState<{
    width: number
    height: number
  } | null>(null)
  const hasScreenshot = displayedScreenshot !== null
  const isFullscreenPreview = hasScreenshot && fullscreen
  const isAgentRunning = busyTask?.id === 'run-agent' || runningAgent
  const interactiveFrame = deviceConnected !== false && !frameStale && !busyTask && onRunInteractiveAction
    ? displayedScreenshot
    : null
  // A gesture belongs to one snapshot. Invalidate it before another frame can
  // be painted or a new command can start with its coordinates.
  if (interaction && interaction.frame !== interactiveFrame) {
    setInteraction(null)
  }
  const draft = interaction && 'draft' in interaction ? interaction : null
  const draftAction = draft?.draft
  const dragStart = interaction && 'pointerId' in interaction ? interaction : null

  // ponytail: busier states reuse the busyTask signal useDeviceController already sets
  // (runTask ids 'connect-device'/'capture-screen'/'disconnect-device') — no new state needed.
  type PlaceholderState =
    | 'connecting'
    | 'capturing'
    | 'disconnecting'
    | 'connected-waiting'
    | 'idle'
  const placeholderState: PlaceholderState =
    busyTask?.id === 'connect-device'
      ? 'connecting'
      : busyTask?.id === 'capture-screen'
        ? 'capturing'
        : busyTask?.id === 'disconnect-device'
          ? 'disconnecting'
          : deviceConnected && !displayedScreenshot
            ? 'connected-waiting'
            : 'idle'
  const showDeviceDock = !displayedScreenshot && !deviceConnected
  const placeholderLabel =
    placeholderState === 'connecting'
      ? copy.connectingDevice
      : placeholderState === 'capturing'
        ? copy.capturingScreen
        : placeholderState === 'disconnecting'
          ? copy.disconnectingDevice
          : placeholderState === 'connected-waiting'
            ? copy.deviceConnected
            : !deviceConnected
              ? copy.connectDeviceCta
              : copy.noScreenshot
  const isPlaceholderBusy = placeholderState !== 'idle' && placeholderState !== 'connected-waiting'

  useBodyOverflow(isFullscreenPreview)

  const layout = displayedScreenshot && screenshotButtonSize
    ? containedImageLayout(displayedScreenshot.screen, screenshotButtonSize)
    : null
  const pendingOverlay = displayedScreenshot
    ? pendingStepOverlay(pendingStep, displayedScreenshot)
    : null
  const cursor: CursorPoint | null = (() => {
    if (!displayedScreenshot || !isAgentRunning || !layout || !pendingStep || !pendingOverlay) return null
    const action = pendingOverlay.action
    if (action.action === 'tap' || action.action === 'long_press' || action.action === 'double_tap') {
      const ss = displayedScreenshot.screen
      return {
        x: (action.x / ss.width) * layout.size.width,
        y: (action.y / ss.height) * layout.size.height,
        visible: true,
        animateMovement: true,
        moveSequence: pendingStep.index,
      }
    }
    return null
  })()
  const stageLabel = displayedScreenshot ? copy.androidScreenshot : placeholderLabel
  const screenAspect = displayedScreenshot
    ? displayedScreenshot.screen.width / displayedScreenshot.screen.height
    : undefined
  const stageClassName = [
    'phone-stage',
    isFullscreenPreview ? 'phone-stage-fullscreen' : '',
    screenAspect && screenAspect > 1 ? 'phone-stage-landscape' : '',
    hasScreenshot ? 'phone-stage-has-screenshot' : 'phone-stage-empty',
  ]
    .filter(Boolean)
    .join(' ')
  const zoomPercent = Math.round(zoom * 100)
  const surfacePercent = hasScreenshot ? zoomPercent : 100

  useOverlayLayer(isFullscreenPreview, () => setFullscreen(false))
  useDialogFocusTrap({
    active: isFullscreenPreview,
    containerRef: stageRef,
    initialFocusRef: fullscreenButtonRef,
  })

  useEffect(() => {
    if (!hasScreenshot) {
      return
    }

    const layer = screenshotLayerRef.current
    const container = layer?.parentElement
    if (!container) {
      return
    }

    const updateSize = (rect?: DOMRectReadOnly) => {
      const measured = rect ?? container.getBoundingClientRect()
      if (measured.width <= 0 || measured.height <= 0) {
        return
      }
      setScreenshotButtonSize((current) =>
        current?.width === measured.width && current.height === measured.height
          ? current
          : { width: measured.width, height: measured.height },
      )
    }

    updateSize()

    if (typeof ResizeObserver === 'undefined') {
      const handleResize = () => updateSize()
      window.addEventListener('resize', handleResize)
      return () => {
        window.removeEventListener('resize', handleResize)
      }
    }

    const observer = new ResizeObserver((entries) => {
      updateSize(entries[0]?.contentRect)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [hasScreenshot])

  function pointerToScreenPoint(event: ReactPointerEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!interactiveFrame || rect.width <= 0 || rect.height <= 0) return null
    const xRatio = (event.clientX - rect.left) / rect.width
    const yRatio = (event.clientY - rect.top) / rect.height
    return {
      rect,
      x: screenCoordinateFromRatio(xRatio, interactiveFrame.screen.width),
      y: screenCoordinateFromRatio(yRatio, interactiveFrame.screen.height),
    }
  }

  function startInteraction(event: ReactPointerEvent<HTMLElement>) {
    if (!interactiveFrame || event.button !== 0) return
    if (event.pointerType === 'touch' && !event.isPrimary) {
      // An unsupported pinch must not turn the first finger's motion into a swipe.
      if (dragStart) setInteraction(null)
      return
    }
    if (dragStart) return
    const point = pointerToScreenPoint(event)
    if (!point) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setInteraction({ frame: interactiveFrame, pointerId: event.pointerId, ...point })
  }

  function finishInteraction(event: ReactPointerEvent<HTMLElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (!dragStart || dragStart.pointerId !== event.pointerId) return

    const end = pointerToScreenPoint(event)
    // Zooming, scrolling or resizing under a stationary pointer can look like
    // a swipe. Only combine endpoints from the same coordinate system.
    if (
      !end || end.rect.left !== dragStart.rect.left || end.rect.top !== dragStart.rect.top ||
      end.rect.width !== dragStart.rect.width || end.rect.height !== dragStart.rect.height
    ) {
      setInteraction(null)
      return
    }
    const distance = Math.hypot(end.x - dragStart.x, end.y - dragStart.y)
    // Pick the opposite edge of the visible preview, even when zoomed and scrolled.
    const viewport = viewportRef.current?.getBoundingClientRect() ?? end.rect
    setInteraction({
      frame: dragStart.frame,
      above: event.clientY > viewport.top + viewport.height / 2,
      draft: distance > POINTER_SWIPE_THRESHOLD_PX
        ? {
            action: 'swipe',
            fromX: dragStart.x,
            fromY: dragStart.y,
            toX: end.x,
            toY: end.y,
            durationMs: DEFAULT_SWIPE_DURATION_MS,
          }
        : {
            action: 'tap',
            x: dragStart.x,
            y: dragStart.y,
          },
    })
  }

  function cancelInteraction(event: ReactPointerEvent<HTMLElement>) {
    // lostpointercapture also fires after a successful pointerup.
    setInteraction((current) =>
      current && 'pointerId' in current && current.pointerId === event.pointerId ? null : current,
    )
  }

  function changeZoom(delta: number) {
    setZoom((current) => clamp(Math.round((current + delta) * 100) / 100, 1, 3))
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || !hasScreenshot) return
    function zoomWithWheel(event: WheelEvent) {
      if ((!event.ctrlKey && !event.metaKey) || !event.deltaY) return
      if (event.target instanceof Element && event.target.closest('.screenshot-modal')) return
      event.preventDefault()
      changeZoom(event.deltaY < 0 ? 0.25 : -0.25)
    }
    // React's delegated wheel listener is passive and cannot stop page zoom.
    viewport.addEventListener('wheel', zoomWithWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', zoomWithWheel)
  }, [hasScreenshot])

  return (
    <section className={stageClassName} aria-label={stageLabel} ref={stageRef}>
      <>
        {showDeviceDock ? (
          <DeviceDock
            copy={copy}
            isBusy={isPlaceholderBusy}
            label={placeholderLabel}
            onConnectDevice={busyTask ? undefined : onConnectDevice}
          />
        ) : (
        <div
          className={isFullscreenPreview ? 'phone-frame phone-frame-fullscreen' : 'phone-frame'}
          style={{ '--phone-aspect': screenAspect } as CSSProperties}
          role={isFullscreenPreview ? 'dialog' : undefined}
          aria-modal={isFullscreenPreview ? true : undefined}
          aria-label={isFullscreenPreview ? copy.fullscreenPhonePreview : undefined}
        >
          <div className="phone-viewport" ref={viewportRef}>
            <div
              className="phone-zoom-surface"
              style={{
                height: `${surfacePercent}%`, width: `${surfacePercent}%`,
                maxWidth: `calc(${surfacePercent}cqh * var(--phone-aspect))`,
                maxHeight: `calc(${surfacePercent}cqw / var(--phone-aspect))`,
              }}
            >
              {displayedScreenshot ? (
                <ScreenshotLightbox
                  screenshot={displayedScreenshot}
                  title={copy.androidScreenshot}
                  thumbnailAlt={copy.androidScreenshot}
                  expandedAlt={copy.expandedAndroidScreenshot}
                  openButtonLabel={copy.openScreenshotFor(copy.androidScreenshot)}
                  dialogLabel={copy.screenshotDialogFor(copy.androidScreenshot)}
                  closeLabel={copy.closeScreenshotPreview}
                  resetZoomLabel={copy.resetScreenshotZoom}
                  thumbnailClassName="phone-screenshot-button"
                  zoomControlsLabel={copy.screenshotZoomControls}
                  zoomInLabel={copy.zoomInScreenshot}
                  zoomOutLabel={copy.zoomOutScreenshot}
                >
                  <span
                    className="screenshot-visible-layer"
                    ref={screenshotLayerRef}
                    style={layout?.style}
                  >
                    {pendingOverlay ? (
                      <ActionOverlay
                        action={pendingOverlay.action}
                        screen={displayedScreenshot.screen}
                        title={pendingOverlay.title}
                      />
                    ) : null}
                    {draftAction ? (
                      <ActionOverlay
                        action={draftAction}
                        screen={displayedScreenshot.screen}
                        title={buildActionPreview(draftAction)}
                      />
                    ) : null}
                    {interactiveFrame ? (
                      <span
                        aria-label={copy.screenshotInteractionLayer}
                        className="screenshot-command-layer"
                        role="presentation"
                        onClick={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                        }}
                        onPointerCancel={cancelInteraction}
                        onLostPointerCapture={cancelInteraction}
                        onPointerDown={startInteraction}
                        onPointerUp={finishInteraction}
                      />
                    ) : null}
                    {cursor && layout ? (
                      <AgentCursor
                        cursor={cursor}
                        isVisible={true}
                        viewportSize={layout.size}
                      />
                    ) : null}
                  </span>
                </ScreenshotLightbox>
              ) : (
                <div className="phone-screen-placeholder" aria-busy={isPlaceholderBusy || undefined}>
                  <div className="phone-empty-state">
                    {isPlaceholderBusy ? (
                      <Loader2 size={22} aria-hidden="true" className="spin" />
                    ) : (
                      <Usb size={22} aria-hidden="true" />
                    )}
                    <strong>{placeholderLabel}</strong>
                    {isPlaceholderBusy ? null : (
                      <span>
                        {placeholderState === 'idle' && !deviceConnected
                          ? copy.connectDeviceHint
                          : copy.noScreenshotHint}
                      </span>
                    )}
                    {placeholderState === 'connected-waiting' && onCaptureScreen ? (
                      <button
                        type="button"
                        className="phone-connect-cta"
                        onClick={onCaptureScreen}
                        disabled={Boolean(busyTask)}
                      >
                        {copy.refreshPreview}
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          </div>
          {frameStale && hasScreenshot && deviceConnected && !busyTask ? (
            <div className="phone-stale-preview" role="status">
              <span>{copy.stalePreview}</span>
              {onCaptureScreen ? (
                <button type="button" className="phone-connect-cta" onClick={onCaptureScreen}>
                  {copy.refreshPreview}
                </button>
              ) : null}
            </div>
          ) : null}
          {interactiveFrame && draftAction ? (
            <div className="screenshot-command-draft" data-above={draft?.above || undefined}>
              <span>{previewInteractiveAction(draftAction)}</span>
              <button
                type="button"
                aria-label={copy.runGeneratedAction}
                onClick={() => {
                  setInteraction(null)
                  onRunInteractiveAction?.(draftAction)
                }}
              >
                <Check size={14} />
                {copy.execute}
              </button>
              <button
                type="button"
                aria-label={copy.clearGeneratedAction}
                onClick={() => setInteraction(null)}
              >
                <X size={14} />
                {copy.clear}
              </button>
            </div>
          ) : null}
        </div>
        )}
        {hasScreenshot ? (
          <div className="phone-zoom-controls" aria-label={copy.screenshotZoomControls}>
            <button
              type="button"
              aria-label={copy.zoomOutScreenshot}
              title={copy.zoomOutScreenshot}
              onClick={() => changeZoom(-0.25)}
              disabled={zoom <= 1}
            >
              <ZoomOut size={14} />
            </button>
            <span>{zoomPercent}%</span>
            <button
              type="button"
              aria-label={copy.zoomInScreenshot}
              title={copy.zoomInScreenshot}
              onClick={() => changeZoom(0.25)}
              disabled={zoom >= 3}
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              aria-label={copy.resetScreenshotZoom}
              title={copy.resetScreenshotZoom}
              onClick={() => setZoom(1)}
              disabled={zoom === 1}
            >
              <RotateCcw size={14} />
            </button>
            <button
              type="button"
              ref={fullscreenButtonRef}
              aria-label={fullscreen ? copy.exitPhoneFullscreen : copy.showPhoneFullscreen}
              title={fullscreen ? copy.exitPhoneFullscreen : copy.showPhoneFullscreen}
              onClick={() => setFullscreen((current) => !current)}
            >
              {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          </div>
        ) : null}
      </>
    </section>
  )
}

function DeviceDock({
  copy,
  isBusy,
  label,
  onConnectDevice,
}: {
  copy: AppCopy
  isBusy: boolean
  label: string
  onConnectDevice?: () => void
}) {
  return (
    <div className="device-dock" aria-busy={isBusy || undefined}>
      <div className="device-dock-visual" aria-hidden="true">
        {isBusy ? (
          <Loader2 className="spin" size={36} />
        ) : (
          <img src={handset} alt="" width="214" height="412" />
        )}
      </div>
      <h2 className="device-dock-title">{isBusy ? label : copy.deviceDockTitle}</h2>
      <p className="device-dock-body">
        {isBusy ? copy.deviceDockConnectingBody : copy.deviceDockBody}
      </p>
      {!isBusy && onConnectDevice ? (
        <button
          type="button"
          className="phone-connect-cta device-dock-cta"
          aria-label={`${copy.connect} ${copy.device}`}
          title={`${copy.connect} ${copy.device}`}
          onClick={onConnectDevice}
        >
          <Usb size={15} aria-hidden="true" />
          {copy.setupStepDeviceAction}
        </button>
      ) : null}
      <p className="device-dock-note">{copy.deviceDockRequirement}</p>
    </div>
  )
}

function previewInteractiveAction(action: AgentAction) {
  if (action.action === 'swipe') {
    return `swipe (${action.fromX}, ${action.fromY}) -> (${action.toX}, ${action.toY})`
  }
  return buildActionPreview(action)
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function screenCoordinateFromRatio(ratio: number, axisSize: number) {
  const maxCoordinate = Math.max(0, axisSize - 1)
  return clamp(Math.round(clamp(ratio, 0, 1) * axisSize), 0, maxCoordinate)
}

function containedImageLayout(
  screen: { width: number; height: number },
  container: { width: number; height: number },
): { style: CSSProperties; size: { width: number; height: number } } | null {
  if (screen.width <= 0 || screen.height <= 0 || container.width <= 0 || container.height <= 0) {
    return null
  }

  const scale = Math.min(container.width / screen.width, container.height / screen.height)
  const size = { width: screen.width * scale, height: screen.height * scale }
  const width = (size.width / container.width) * 100
  const height = (size.height / container.height) * 100
  return {
    size,
    style: {
      height: percent(height),
      left: percent((100 - width) / 2),
      top: percent((100 - height) / 2),
      width: percent(width),
    },
  }
}

function percent(value: number) {
  return `${Math.round(value * 10000) / 10000}%`
}

type ActionOverlayProps = {
  action: AgentAction
  screen: { width: number; height: number }
  title?: string
}

function pendingStepOverlay(
  pendingStep: AgentStep | null,
  displayedScreenshot: ScreenshotSource,
): { action: AgentAction; title: string } | null {
  if (!pendingStep) {
    return null
  }

  const pendingView = modelScreenshotView(pendingStep.screenshot)
  if (
    pendingView.dataUrl !== displayedScreenshot.dataUrl ||
    pendingView.screen.width !== displayedScreenshot.screen.width ||
    pendingView.screen.height !== displayedScreenshot.screen.height
  ) {
    return null
  }

  return {
    action: mapActionCoordinates(
      pendingStep.executionAction,
      pendingStep.screenshot.screen,
      displayedScreenshot.screen,
    ),
    title: buildActionPreview(pendingStep.executionAction),
  }
}

function ActionOverlay({ action, screen, title }: ActionOverlayProps) {
  const rawSwipeMarkerId = useId()
  const swipeMarkerId = `swipe-arrow-${rawSwipeMarkerId.replace(/:/g, '')}`

  if (action.action === 'tap' || action.action === 'long_press' || action.action === 'double_tap') {
    return (
      <span
        className={`tap-marker ${action.action}`}
        title={title}
        style={{
          left: `${(action.x / screen.width) * 100}%`,
          top: `${(action.y / screen.height) * 100}%`,
        }}
      />
    )
  }

  if (action.action === 'swipe') {
    const durationMs = action.durationMs ?? DEFAULT_SWIPE_DURATION_MS
    const labelPosition = swipeLabelPosition(action, screen)

    return (
      <>
        <svg
          aria-label={`Swipe path ${durationMs} ms`}
          className="swipe-path"
          preserveAspectRatio="none"
          role="img"
          viewBox={`0 0 ${screen.width} ${screen.height}`}
        >
          {title ? <title>{title}</title> : null}
          <defs>
            <marker
              id={swipeMarkerId}
              markerHeight="8"
              markerWidth="8"
              orient="auto"
              refX="7"
              refY="4"
              viewBox="0 0 8 8"
            >
              <path className="swipe-path-arrowhead" d="M 0 0 L 8 4 L 0 8 z" />
            </marker>
          </defs>
          <line
            className="swipe-path-line"
            markerEnd={`url(#${swipeMarkerId})`}
            x1={action.fromX}
            x2={action.toX}
            y1={action.fromY}
            y2={action.toY}
          />
        </svg>
        <span className="swipe-duration-label" style={labelPosition}>
          {durationMs} ms
        </span>
        <span
          className="swipe-marker start"
          title={title}
          style={{
            left: `${(action.fromX / screen.width) * 100}%`,
            top: `${(action.fromY / screen.height) * 100}%`,
          }}
        />
        <span
          className="swipe-marker end"
          title={title}
          style={{
            left: `${(action.toX / screen.width) * 100}%`,
            top: `${(action.toY / screen.height) * 100}%`,
          }}
        />
      </>
    )
  }

  return null
}

function swipeLabelPosition(
  action: Extract<AgentAction, { action: 'swipe' }>,
  screen: { width: number; height: number },
): CSSProperties {
  return {
    left: `${(((action.fromX + action.toX) / 2) / screen.width) * 100}%`,
    top: `${(((action.fromY + action.toY) / 2) / screen.height) * 100}%`,
  }
}
