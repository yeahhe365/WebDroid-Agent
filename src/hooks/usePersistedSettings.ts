import { useLayoutEffect, useRef } from 'react'
import { useCrossTabSettings } from './useCrossTabSettings'
import {
  mergeConcurrentSettings,
  normalizeSettings,
  saveSettings,
  type AppSettings,
  type SettingsStorage,
} from '../lib/settings'

/**
 * Persists settings on every change and reports the first failure.
 *
 * A refused write (full quota, storage disabled) leaves the change in memory only,
 * so it looks applied until the next reload, when it is silently gone. `onPersistFailed`
 * fires on the success → failure transition only: without that, every keystroke in a
 * field would try to write again and push another warning.
 */
export function usePersistedSettings(
  settings: AppSettings,
  storage?: SettingsStorage,
  onPersistFailed?: () => void,
  onMerged?: (next: AppSettings) => void,
) {
  const unsavedRef = useRef<AppSettings | null>(null)
  const onFailedRef = useRef(onPersistFailed)
  const onMergedRef = useRef(onMerged)
  const previousRef = useRef(settings)

  useLayoutEffect(() => {
    onFailedRef.current = onPersistFailed
    onMergedRef.current = onMerged
  })

  // A remote snapshot is the new baseline, not a local edit. Another write
  // may arrive between receiving the event and React committing its updates.
  function applyRemote(next: AppSettings) {
    previousRef.current = next
    onMergedRef.current?.(next)
  }

  function receiveRemote(next: AppSettings) {
    const pending = unsavedRef.current
    if (!pending) return applyRemote(next)

    // Preserve edits that could not be written. Keep the actual remote snapshot
    // as the baseline, including across multiple events before the next render.
    const merged = mergeConcurrentSettings(previousRef.current, next, pending)
    previousRef.current = next
    unsavedRef.current = merged
    onMergedRef.current?.(merged)
  }
  useCrossTabSettings(settings, onMerged ? receiveRemote : undefined)

  useLayoutEffect(() => {
    const local = normalizeSettings(settings)
    const previous = previousRef.current
    previousRef.current = local
    const saved = saveSettings(local, storage, previous, onMergedRef.current ? applyRemote : undefined)
    if (saved) {
      unsavedRef.current = null
      return
    }
    previousRef.current = previous
    const firstFailure = !unsavedRef.current
    unsavedRef.current = local
    if (firstFailure) onFailedRef.current?.()
  }, [settings, storage])
}
