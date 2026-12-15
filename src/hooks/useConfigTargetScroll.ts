import { useEffect } from 'react'
import { CONFIG_TARGET_IDS, type ConfigTarget } from '../components/configTargets'

// Run inside the lazy drawer. A request cancelled before it mounts cannot
// expand a section during the next visit.
export function useConfigTargetScroll(target: ConfigTarget | null) {
  useEffect(() => {
    if (!target) return
    const section = document.getElementById(CONFIG_TARGET_IDS[target])
    if (!section) return
    const details = section instanceof HTMLDetailsElement ? section : section.querySelector('details')
    if (details) details.open = true
    section.scrollIntoView?.({
      block: 'nearest',
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }, [target])
}
