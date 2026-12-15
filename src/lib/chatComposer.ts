const CHAT_COMPOSER_SELECTOR = 'textarea[name="chatMessage"]'

/** Focuses the chat composer textarea (used by the global focus shortcut). */
export function focusChatComposer() {
  document.querySelector<HTMLTextAreaElement>(CHAT_COMPOSER_SELECTOR)?.focus()
}

// One store per app instance. Drafts survive a workspace unmount, stay out
// of browser storage and only re-render the composer on each keystroke.
export function createChatDrafts() {
  const drafts = new Map<string, string>()
  const listeners = new Set<() => void>()
  function notify() {
    for (const listener of listeners) listener()
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    get(id: string) { return drafts.get(id) ?? '' },
    set(id: string, value: string) {
      if (value) drafts.set(id, value)
      else drafts.delete(id)
      notify()
    },
    clear() {
      drafts.clear()
      notify()
    },
  }
}
