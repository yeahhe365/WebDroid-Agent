// @vitest-environment jsdom

import { StrictMode } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDisplayImageUrl } from './useDisplayImageUrl'

// 1x1 transparent PNG
const PNG_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function Probe({ source }: { source: string | null }) {
  const url = useDisplayImageUrl(source)
  return <img alt="probe" src={url ?? undefined} />
}

describe('useDisplayImageUrl', () => {
  const live = new Set<string>()
  let counter = 0
  const original = {
    create: (URL as unknown as { createObjectURL?: unknown }).createObjectURL,
    revoke: (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL,
  }

  beforeEach(() => {
    live.clear()
    counter = 0
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => {
        const url = `blob:test/${(counter += 1)}`
        live.add(url)
        return url
      }),
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((url: string) => {
        live.delete(url)
      }),
    })
  })

  afterEach(() => {
    cleanup()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: original.create })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: original.revoke })
  })

  it('shows a blob URL that is still alive once mounted', () => {
    render(<Probe source={PNG_A} />)

    const src = screen.getByAltText('probe').getAttribute('src') ?? ''
    expect(src.startsWith('blob:')).toBe(true)
    expect(live.has(src)).toBe(true)
  })

  it('does not revoke the URL it is displaying when StrictMode re-runs effects', () => {
    // StrictMode mounts, unmounts and re-mounts every effect in development. A
    // hook that revokes in cleanup but keeps serving the same memoised URL leaves
    // the <img> pointing at a revoked blob (ERR_FILE_NOT_FOUND).
    render(
      <StrictMode>
        <Probe source={PNG_A} />
      </StrictMode>,
    )

    const src = screen.getByAltText('probe').getAttribute('src') ?? ''
    expect(src.startsWith('blob:')).toBe(true)
    expect(live.has(src)).toBe(true)
  })

  it('revokes the previous URL when the source changes and everything on unmount', () => {
    const { rerender, unmount } = render(
      <StrictMode>
        <Probe source={PNG_A} />
      </StrictMode>,
    )
    const first = screen.getByAltText('probe').getAttribute('src') ?? ''

    rerender(
      <StrictMode>
        <Probe source={PNG_B} />
      </StrictMode>,
    )
    const second = screen.getByAltText('probe').getAttribute('src') ?? ''

    expect(second).not.toBe(first)
    expect(live.has(first)).toBe(false)
    expect(live.has(second)).toBe(true)
    expect(live.size).toBe(1)

    unmount()
    expect(live.size).toBe(0)
  })

  it('shares one URL between components showing the same screenshot and revokes it after the last one', () => {
    const first = render(<Probe source={PNG_A} />)
    const second = render(<Probe source={PNG_A} />)

    const srcs = screen.getAllByAltText('probe').map((img) => img.getAttribute('src'))
    expect(new Set(srcs).size).toBe(1)
    expect(counter).toBe(1)

    first.unmount()
    expect(live.size).toBe(1)

    second.unmount()
    expect(live.size).toBe(0)
  })

  it('passes non-data URLs through untouched and creates nothing', () => {
    render(<Probe source="https://example.com/a.png" />)

    expect(screen.getByAltText('probe').getAttribute('src')).toBe('https://example.com/a.png')
    expect(counter).toBe(0)
  })

  it('returns null for an empty source', () => {
    render(<Probe source={null} />)

    expect(screen.getByAltText('probe').hasAttribute('src')).toBe(false)
    expect(counter).toBe(0)
  })
})
