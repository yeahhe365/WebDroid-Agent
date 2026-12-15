import { useEffect, useRef, useState } from 'react'
import { APP_COPY, type AppCopy } from '../lib/appCopy'
import {
  APP_CARDS_KEY,
  commitAppCards,
  createDefaultAppCards,
  loadAppCards,
  parseAppCardsJson,
  serializeAppCards,
  type AppCardMap,
} from '../lib/appCards'
import {
  loadCustomToolDefinitions,
  loadSecretRecordsDecrypted,
  parseCustomToolDefinitionsJson,
  parseSecretRecordsJson,
  saveCustomToolDefinitions,
  saveSecretRecords,
  serializeCustomToolDefinitions,
  serializeSecretRecords,
  type SecretRecord,
} from '../lib/agentResources'

type ResourceError =
  | 'invalidAppCardsJson'
  | 'invalidCustomToolsJson'
  | 'invalidSecretsJson'
  | 'secretsLoadFailed'
  | 'settingsNotSaved'
  | null

export function useLocalResourcesState(copy: AppCopy = APP_COPY['en-US']) {
  const [appCards, setAppCards] = useState(() => loadAppCards())
  const [appCardsJson, setAppCardsJson] = useState(() => serializeAppCards(appCards))
  const [appCardsJsonError, setAppCardsJsonError] = useState<ResourceError | 'changed' | 'storage'>(null)
  const unsavedBase = useRef<AppCardMap | null>(null)
  const [secretRecords, setSecretRecords] = useState<SecretRecord[]>([])
  const [secretRecordsJson, setSecretRecordsJson] = useState(() =>
    serializeSecretRecords(secretRecords),
  )
  const [secretRecordsJsonError, setSecretRecordsJsonError] = useState<ResourceError>(null)
  const secretEditRef = useRef(0)
  const hasValidSecretEditRef = useRef(false)
  const [customTools, setCustomTools] = useState(() => loadCustomToolDefinitions())
  const [customToolsJson, setCustomToolsJson] = useState(() =>
    serializeCustomToolDefinitions(customTools),
  )
  const [customToolsJsonError, setCustomToolsJsonError] = useState<ResourceError>(null)

  // Decrypt any previously-encrypted secret values on mount, so the rest of the
  // app works with plaintext values in memory while they remain encrypted at rest.
  useEffect(() => {
    let active = true
    void loadSecretRecordsDecrypted()
      .then((decrypted) => {
        if (!active || hasValidSecretEditRef.current || !decrypted.length) return
        setSecretRecords(decrypted)
        if (!secretEditRef.current) setSecretRecordsJson(serializeSecretRecords(decrypted))
      })
      .catch(() => {
        if (active && !secretEditRef.current) setSecretRecordsJsonError('secretsLoadFailed')
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    function refresh(event: StorageEvent) {
      if (event.key !== null && event.key !== APP_CARDS_KEY) return
      // Keep uncommitted edits in the settings JSON editor.
      if (appCardsJsonError === 'invalidAppCardsJson' || appCardsJsonError === 'settingsNotSaved') return
      const latest = loadAppCards()
      setAppCards(latest)
      setAppCardsJson(serializeAppCards(latest))
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [appCardsJsonError])

  // The visual editor owns its draft. The raw settings editor supports temporary
  // in-memory changes even when the browser has disabled local storage.
  function updateAppCardsJson(value: string, base?: AppCardMap) {
    if (!base) setAppCardsJson(value)
    try {
      const next = parseAppCardsJson(value)
      const original = unsavedBase.current ?? base ?? appCards
      const result = commitAppCards(original, next)
      if (!result) {
        if (!base) {
          unsavedBase.current = original
          setAppCards(next)
        }
        setAppCardsJsonError(base ? 'storage' : 'settingsNotSaved')
        return false
      }
      unsavedBase.current = null
      setAppCards(result.cards)
      const serialized = serializeAppCards(result.cards)
      if (base || serialized !== serializeAppCards(next)) setAppCardsJson(serialized)
      setAppCardsJsonError(result.changed ? 'changed' : null)
      return !result.changed
    } catch {
      setAppCardsJsonError('invalidAppCardsJson')
      return false
    }
  }

  function resetAppCards() {
    updateAppCardsJson(serializeAppCards(createDefaultAppCards()))
  }

  function updateSecretRecordsJson(value: string) {
    const edit = ++secretEditRef.current
    setSecretRecordsJson(value)
    try {
      const nextSecrets = parseSecretRecordsJson(value)
      hasValidSecretEditRef.current = true
      setSecretRecords(nextSecrets)
      setSecretRecordsJsonError(null)
      void saveSecretRecords(nextSecrets).then((saved) => {
        if (!saved && secretEditRef.current === edit) setSecretRecordsJsonError('settingsNotSaved')
      })
    } catch {
      setSecretRecordsJsonError('invalidSecretsJson')
    }
  }

  function updateCustomToolsJson(value: string) {
    setCustomToolsJson(value)
    try {
      const nextTools = parseCustomToolDefinitionsJson(value)
      setCustomTools(nextTools)
      setCustomToolsJsonError(saveCustomToolDefinitions(nextTools) ? null : 'settingsNotSaved')
    } catch {
      setCustomToolsJsonError('invalidCustomToolsJson')
    }
  }

  return {
    appCards,
    appCardsJson,
    appCardsJsonError: appCardsJsonError === 'changed'
      ? (copy === APP_COPY['zh-CN'] ? '卡片已更新，请核对后重试。' : 'Cards changed. Review and try again.')
      : appCardsJsonError === 'storage'
        ? (copy === APP_COPY['zh-CN'] ? '保存失败，请检查浏览器存储后重试。' : 'Could not save. Check browser storage and retry.')
        : appCardsJsonError && copy[appCardsJsonError],
    customTools,
    customToolsJson,
    customToolsJsonError: customToolsJsonError && copy[customToolsJsonError],
    resetAppCards,
    secretRecords,
    secretRecordsJson,
    secretRecordsJsonError: secretRecordsJsonError && copy[secretRecordsJsonError],
    updateAppCardsJson,
    updateCustomToolsJson,
    updateSecretRecordsJson,
  }
}
