import { useCallback, useMemo, useSyncExternalStore } from 'react'

/**
 * Prefer a blob: URL for display so large data: URLs are not re-decoded from
 * base64 on every image paint. Revokes previous blob URLs on change/unmount.
 *
 * The blob URL is owned by a subscription, not by render. Creating it while
 * rendering (e.g. in useMemo) and revoking it in an effect cleanup breaks under
 * StrictMode: React mounts, unmounts and re-mounts the effect, the cleanup revokes
 * the URL, and the memoised value keeps pointing at it (ERR_FILE_NOT_FOUND).
 * Here subscribing creates (or shares) the URL and the last unsubscribe revokes
 * it, so a re-mount simply gets a fresh one.
 *
 * Parsing is local (no fetch) so tests and CSP never need network for data URLs.
 */
export function useDisplayImageUrl(source: string | null | undefined): string | null {
  const subscribe = useMemo(() => subscribeToSource(source), [source])
  const getSnapshot = useCallback(() => (source ? (entries.get(source)?.url ?? null) : null), [source])

  return useSyncExternalStore(subscribe, getSnapshot, () => null)
}

type DisplayUrlEntry = { url: string; refs: number }

const entries = new Map<string, DisplayUrlEntry>()
const listeners = new Set<() => void>()

function subscribeToSource(source: string | null | undefined) {
  return (onChange: () => void) => {
    if (!source) {
      return () => {}
    }

    let entry = entries.get(source)
    if (!entry) {
      entry = { url: toDisplayUrl(source), refs: 0 }
      entries.set(source, entry)
    }
    entry.refs += 1
    listeners.add(onChange)
    // Subscribing is what makes the URL exist, so tell React to re-read it.
    for (const listener of listeners) {
      listener()
    }

    const owned = entry
    return () => {
      listeners.delete(onChange)
      owned.refs -= 1
      if (owned.refs === 0) {
        entries.delete(source)
        if (owned.url.startsWith('blob:')) {
          URL.revokeObjectURL(owned.url)
        }
      }
    }
  }
}

function toDisplayUrl(source: string): string {
  if (!source.startsWith('data:')) {
    return source
  }
  return dataUrlToObjectUrl(source)
}

function dataUrlToObjectUrl(dataUrl: string): string {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return dataUrl
  }

  try {
    const commaIndex = dataUrl.indexOf(',')
    if (commaIndex < 0) {
      return dataUrl
    }

    const meta = dataUrl.slice(5, commaIndex)
    const payload = dataUrl.slice(commaIndex + 1)
    const mime = meta.split(';')[0] || 'application/octet-stream'
    const isBase64 = /;base64/i.test(meta)

    let bytes: Uint8Array
    if (isBase64) {
      const binary = atob(payload)
      bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index)
      }
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(payload))
    }

    return URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: mime }))
  } catch {
    return dataUrl
  }
}
