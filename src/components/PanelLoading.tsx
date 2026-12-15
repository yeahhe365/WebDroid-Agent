import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { useBodyOverflow } from '../hooks/useBodyOverflow'
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap'
import { useOverlayLayer } from '../hooks/useOverlayLayer'
import { useAppCopy } from './AppContext'
import { Button } from './primitives'

// While the real panel is still downloading, keep keyboard shortcuts away
// from the underlying workspace and let the user dismiss a stalled load.
export function PanelLoading({ onCancel }: { onCancel: () => void }) {
  const copy = useAppCopy()
  const containerRef = useRef<HTMLDivElement>(null)
  useBodyOverflow(true)
  useOverlayLayer(true, onCancel)
  useDialogFocusTrap({ active: true, containerRef })

  return createPortal(
    <div className="panel-loading" role="dialog" aria-modal="true" aria-label={copy.loadingPanel} ref={containerRef}>
      <span role="status">{copy.loadingPanel}</span>
      <Button size="sm" onClick={onCancel}>{copy.cancel}</Button>
    </div>,
    document.body,
  )
}
