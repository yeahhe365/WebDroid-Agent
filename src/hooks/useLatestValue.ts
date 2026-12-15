import { useLayoutEffect, useRef } from 'react'

export function useLatestValue<T>(value: T) {
  const ref = useRef(value)

  // Timers and Web Locks callbacks may run between layout and passive effects.
  useLayoutEffect(() => {
    ref.current = value
  }, [value])

  return ref
}
