import { useEffect, useRef } from 'react'
import { saveSettings, type AppSettings, type SettingsStorage } from '../lib/settings'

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
) {
  const failingRef = useRef(false)
  const onFailedRef = useRef(onPersistFailed)

  useEffect(() => {
    onFailedRef.current = onPersistFailed
  })

  useEffect(() => {
    const saved = saveSettings(settings, storage)
    if (saved) {
      failingRef.current = false
      return
    }
    if (!failingRef.current) {
      failingRef.current = true
      onFailedRef.current?.()
    }
  }, [settings, storage])
}
