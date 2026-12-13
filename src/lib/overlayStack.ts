/**
 * A tiny stack for modal-like surfaces.
 *
 * Every dialog/drawer that owns Escape pushes a layer while it is open. The
 * global capture listener routes Escape to the top layer only, so a screenshot
 * lightbox inside the phone preview no longer closes the whole app or stops an
 * agent run, and an installed-apps dialog no longer closes its parent drawer.
 *
 * The same stack answers "is a modal open right now?" for the global shortcuts.
 * App used to keep its own list of modal flags, which silently missed the overlays
 * owned by child components (installed apps, screenshot lightbox, fullscreen
 * preview), so Cmd+K/Cmd+B/Cmd+J fired straight through them.
 */
type OverlayLayer = {
  id: number
  onEscape: () => void
}

const layers: OverlayLayer[] = []
const subscribers = new Set<() => void>()
let nextLayerId = 1
let listenerInstalled = false

function notify() {
  for (const subscriber of subscribers) {
    subscriber()
  }
}

function handleEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || layers.length === 0) {
    return
  }

  // Let a native select popup and IME composition consume Escape first.
  const target = event.target
  if (target instanceof HTMLElement) {
    if (event.isComposing) {
      return
    }
    if (target.tagName === 'SELECT') {
      // Consume this Escape for the select only. Swallowing it outright left the
      // dialog unclosable for as long as the select kept focus — and a select keeps
      // focus after its popup closes, so Escape then did nothing at all. Dropping
      // focus here means the next Escape reaches the overlay as usual.
      target.blur()
      return
    }
  }

  const top = layers[layers.length - 1]
  event.preventDefault()
  event.stopImmediatePropagation()
  top.onEscape()
}

function ensureListener() {
  if (listenerInstalled || typeof window === 'undefined') {
    return
  }
  listenerInstalled = true
  // Capture phase: this runs before App-level shortcuts (Cmd/Ctrl+K/B/J) and
  // before any legacy bubble-phase Escape handlers.
  window.addEventListener('keydown', handleEscape, true)
}

export function pushOverlayLayer(onEscape: () => void): () => void {
  ensureListener()
  const layer: OverlayLayer = { id: nextLayerId, onEscape }
  nextLayerId += 1
  layers.push(layer)
  notify()

  return () => {
    const index = layers.findIndex((entry) => entry.id === layer.id)
    if (index >= 0) {
      layers.splice(index, 1)
      notify()
    }
  }
}

export function hasOpenOverlay(): boolean {
  return layers.length > 0
}

export function openOverlayCount(): number {
  return layers.length
}

/** Notifies on every push/pop. Used by `useOpenOverlayCount` to stay reactive. */
export function subscribeOverlayStack(subscriber: () => void): () => void {
  subscribers.add(subscriber)
  return () => {
    subscribers.delete(subscriber)
  }
}

/** Test helper: drop layers left behind by an interrupted render. */
export function resetOverlayStackForTests() {
  layers.length = 0
  notify()
}
