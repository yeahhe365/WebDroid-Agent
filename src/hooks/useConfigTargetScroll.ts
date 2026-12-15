import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { CONFIG_TARGET_IDS, type ConfigTarget } from '../components/configTargets'

export function useConfigTargetScroll(
  configSidebarOpen: boolean,
  setConfigSidebarOpen: Dispatch<SetStateAction<boolean>>,
) {
  const [configTarget, setConfigTarget] = useState<ConfigTarget | null>(null)

  useEffect(() => {
    if (!configSidebarOpen || !configTarget) {
      return
    }

    const scrollToTarget = () => {
      const element = document.getElementById(CONFIG_TARGET_IDS[configTarget])
      if (!element) return false
      const details =
        element instanceof HTMLDetailsElement
          ? element
          : element?.querySelector<HTMLDetailsElement>('details')
      if (details) {
        details.open = true
      }
      if (element && typeof element.scrollIntoView === 'function') {
        element.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }
      setConfigTarget(null)
      return true
    }

    if (scrollToTarget()) return
    // The sidebar is loaded on demand. Keep the requested section pending until
    // its lazy chunk has mounted instead of silently dropping the first jump.
    const observer = new MutationObserver(() => {
      if (scrollToTarget()) observer.disconnect()
    })
    observer.observe(document.body, { childList: true, subtree: true })

    return () => observer.disconnect()
  }, [configSidebarOpen, configTarget])

  const openConfigTarget = useCallback(
    (target: ConfigTarget) => {
      setConfigSidebarOpen(true)
      setConfigTarget(target)
    },
    [setConfigSidebarOpen],
  )

  return openConfigTarget
}
