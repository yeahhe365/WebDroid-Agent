// @vitest-environment jsdom
import { lazy, Suspense, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import { openOverlayCount } from '../lib/overlayStack'
import { AppProvider } from './AppContext'
import { PanelLoading } from './PanelLoading'

afterEach(cleanup)

it.each(['Escape', 'Cancel'])('dismisses a pending panel with %s without opening it on late arrival', async action => {
  let release!: () => void
  const Panel = lazy(async () => {
    await new Promise<void>(resolve => { release = resolve })
    return { default: () => <p>Loaded</p> }
  })
  function Example() {
    const [open, setOpen] = useState(false)
    return <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
      <button onClick={() => setOpen(true)}>Open</button>
      {open && <Suspense fallback={<PanelLoading onCancel={() => setOpen(false)} />}>
        <Panel />
      </Suspense>}
    </AppProvider>
  }

  render(<Example />)
  const open = screen.getByText('Open')
  open.focus()
  fireEvent.click(open)
  const cancel = screen.getByRole('button', { name: 'Cancel' })
  expect(document.activeElement).toBe(cancel)
  expect(openOverlayCount()).toBe(1)
  expect(document.body.style.overflow).toBe('hidden')
  if (action === 'Escape') fireEvent.keyDown(cancel, { key: 'Escape' })
  else fireEvent.click(cancel)
  expect(document.activeElement).toBe(open)
  expect(openOverlayCount()).toBe(0)
  expect(document.body.style.overflow).toBe('')
  await act(async () => release())
  expect(screen.queryByText('Loaded')).toBeNull()
  fireEvent.click(open)
  expect(await screen.findByText('Loaded')).toBeTruthy()
})
