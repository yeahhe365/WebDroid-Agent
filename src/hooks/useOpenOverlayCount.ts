import { useSyncExternalStore } from 'react'
import { openOverlayCount, subscribeOverlayStack } from '../lib/overlayStack'

/**
 * How many modal-like surfaces are open right now, kept reactive.
 *
 * Global shortcuts must not fire through a modal. App previously listed the modal
 * flags it owned, which missed the overlays owned by child components, so the
 * shortcuts fired straight through the installed-apps dialog, the screenshot
 * lightbox and the fullscreen preview.
 */
export function useOpenOverlayCount(): number {
  return useSyncExternalStore(subscribeOverlayStack, openOverlayCount, openOverlayCount)
}
