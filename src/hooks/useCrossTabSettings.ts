import { useEffect, useLayoutEffect, useRef } from 'react'
import {
  readSettingsFromStorageEvent,
  type AppSettings,
} from '../lib/settings'

/**
 * Keeps this tab in step with settings written by another tab.
 *
 * `storage` events only fire in OTHER documents, never in the one that wrote, so
 * this cannot feed back on itself through the write alone. The apply step does
 * re-save the merged result, so a value the merge tightened is written back once and
 * then both tabs agree.
 *
 * The latest settings and apply function are read through refs so the listener is
 * registered once instead of being torn down on every settings change.
 */
export function useCrossTabSettings(
  current: AppSettings,
  apply?: (next: AppSettings) => void,
): void {
  const currentRef = useRef(current)
  const applyRef = useRef(apply)

  useLayoutEffect(() => {
    currentRef.current = current
    applyRef.current = apply
  })

  useEffect(() => {
    function handleStorage(event: StorageEvent) {
      if (!applyRef.current) return
      // Storage events queue up while a tab is busy. Applying a superseded
      // snapshot would save it over the newer change and echo it to every tab.
      if (event.storageArea && event.key) {
        try {
          if (
            event.storageArea !== globalThis.localStorage ||
            event.storageArea.getItem(event.key) !== event.newValue
          ) {
            return
          }
        } catch {
          return
        }
      }
      const next = readSettingsFromStorageEvent(event, currentRef.current)
      if (next) {
        currentRef.current = next
        applyRef.current(next)
      }
    }

    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }, [])
}
