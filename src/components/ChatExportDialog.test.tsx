// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import * as files from '../lib/fileExport'
import { AppProvider } from './AppContext'
import { ChatExportDialog } from './ChatExportDialog'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('requires explicit selection and a preview, then downloads exactly those bytes', async () => {
  const load = vi.fn().mockResolvedValue([
    { role: 'user', content: 'Keep private' },
    { role: 'assistant', content: 'Call 13800138000' },
    { role: 'observation', content: 'Screen data' },
  ])
  const download = vi.spyOn(files, 'downloadBlob').mockImplementation(() => {})
  const close = vi.fn()
  render(<AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
    <ChatExportDialog load={load} id="x" close={close} />
  </AppProvider>)
  expect(await screen.findByText(/Call •••/)).toBeTruthy()
  expect(load).toHaveBeenCalledWith('x')
  expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  expect(screen.getByText('Preview')).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('checkbox', { name: /select all/i }))
  fireEvent.click(screen.getByRole('checkbox', { name: /keep private/i }))
  fireEvent.click(screen.getByText('Preview'))
  expect(download).not.toHaveBeenCalled()
  const preview = document.querySelector('pre')!.textContent!
  expect(preview).toContain('Call •••')
  expect(preview).not.toMatch(/Keep private|Screen data|138001/)
  fireEvent.click(screen.getByText('Back'))
  expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(1)
  fireEvent.click(screen.getByText('Preview'))
  fireEvent.click(screen.getByText('Download .md'))
  const [filename, blob] = download.mock.calls[0]
  expect(filename).toBe('webdroid-chat.md')
  expect(blob.size).toBe(new TextEncoder().encode(preview).length)
  expect(close).toHaveBeenCalledOnce()
})
