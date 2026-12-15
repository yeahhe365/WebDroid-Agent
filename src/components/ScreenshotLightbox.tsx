import { Maximize2, Minus, Plus, RotateCcw, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useBodyOverflow } from '../hooks/useBodyOverflow'
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap'
import { useDisplayImageUrl } from '../hooks/useDisplayImageUrl'
import { useOverlayLayer } from '../hooks/useOverlayLayer'

export type ScreenshotSource = {
  dataUrl: string
  screen: {
    width: number
    height: number
  }
}

export type ScreenshotLightboxProps = {
  screenshot: ScreenshotSource
  title: string
  thumbnailAlt: string
  expandedAlt: string
  openButtonLabel?: string
  dialogLabel?: string
  closeLabel?: string
  resetZoomLabel?: string
  thumbnailClassName: string
  zoomControlsLabel?: string
  zoomInLabel?: string
  zoomOutLabel?: string
  overlayClassName?: string
  modalClassName?: string
  panelClassName?: string
  headerClassName?: string
  closeClassName?: string
  children?: ReactNode
}

export function ScreenshotLightbox({
  screenshot,
  title,
  thumbnailAlt,
  expandedAlt,
  openButtonLabel,
  dialogLabel,
  closeLabel = 'Close screenshot preview',
  resetZoomLabel = 'Reset screenshot zoom',
  thumbnailClassName,
  zoomControlsLabel = 'Screenshot zoom controls',
  zoomInLabel = 'Zoom in screenshot',
  zoomOutLabel = 'Zoom out screenshot',
  overlayClassName = 'log-screenshot-overlay',
  modalClassName = 'screenshot-modal',
  panelClassName = 'screenshot-modal-panel',
  headerClassName = 'screenshot-modal-header',
  closeClassName = 'screenshot-modal-close',
  children,
}: ScreenshotLightboxProps) {
  const [open, setOpen] = useState(false)
  const [zoom, setZoom] = useState(1)
  const panelRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const zoomPercent = Math.round(zoom * 100)
  const displayUrl = useDisplayImageUrl(screenshot.dataUrl) ?? screenshot.dataUrl

  useBodyOverflow(open)
  useOverlayLayer(open, () => setOpen(false))
  useDialogFocusTrap({
    active: open,
    containerRef: panelRef,
    initialFocusRef: closeButtonRef,
  })

  function openLightbox() {
    setZoom(1)
    setOpen(true)
  }

  function updateZoom(delta: number) {
    setZoom((current) => {
      const next = current + delta
      return Math.min(4, Math.max(0.5, Math.round(next * 100) / 100))
    })
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (!open || !viewport) return
    function zoomScreenshot(event: WheelEvent) {
      if (!event.deltaY) return
      event.preventDefault()
      updateZoom(event.deltaY < 0 ? 0.15 : -0.15)
    }
    // React delegates wheel events passively, so the page could also zoom.
    viewport.addEventListener('wheel', zoomScreenshot, { passive: false })
    return () => viewport.removeEventListener('wheel', zoomScreenshot)
  }, [open])

  return (
    <>
      <button
        type="button"
        className={thumbnailClassName}
        aria-label={openButtonLabel ?? `Open screenshot for ${title}`}
        onClick={openLightbox}
      >
        <img src={displayUrl} alt={thumbnailAlt} decoding="async" loading="lazy" />
        {children}
        <span className={overlayClassName}>
          <Maximize2 size={14} />
        </span>
      </button>

      {open ? (
        <div
          className={modalClassName}
          role="dialog"
          aria-modal="true"
          aria-label={dialogLabel ?? `Screenshot for ${title}`}
          onClick={() => setOpen(false)}
        >
          <div className={panelClassName} onClick={(event) => event.stopPropagation()} ref={panelRef}>
            <div className={headerClassName}>
              <div>
                <strong>{title}</strong>
                <small>
                  {screenshot.screen.width}x{screenshot.screen.height}
                </small>
              </div>
              <div className="screenshot-modal-toolbar">
                <div className="screenshot-modal-zoom-controls" aria-label={zoomControlsLabel}>
                  <button
                    type="button"
                    aria-label={zoomOutLabel}
                    title={zoomOutLabel}
                    onClick={() => updateZoom(-0.25)}
                    disabled={zoom <= 0.5}
                  >
                    <Minus size={14} />
                  </button>
                  <span>{zoomPercent}%</span>
                  <button
                    type="button"
                    aria-label={zoomInLabel}
                    title={zoomInLabel}
                    onClick={() => updateZoom(0.25)}
                    disabled={zoom >= 4}
                  >
                    <Plus size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={resetZoomLabel}
                    title={resetZoomLabel}
                    onClick={() => setZoom(1)}
                    disabled={zoom === 1}
                  >
                    <RotateCcw size={14} />
                  </button>
                </div>
                <button
                  type="button"
                  className={closeClassName}
                  onClick={() => setOpen(false)}
                  aria-label={closeLabel}
                  ref={closeButtonRef}
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="screenshot-modal-viewport" ref={viewportRef}>
              <img
                src={displayUrl}
                alt={expandedAlt}
                decoding="async"
                style={{
                  height: `${zoomPercent}%`,
                  maxWidth: `${zoomPercent}%`,
                  maxHeight: `calc(${zoomPercent}cqw * ${screenshot.screen.height / screenshot.screen.width})`,
                }}
              />
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
