// @vitest-environment jsdom
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ModelsPanel } from './ModelsPanel'
import { UsagePanel } from './UsagePanel'
import { createModelRouter } from '../lib/modelRouter'
import { clearUsage, readUsage, recordUsage, setRates } from '../lib/usageStats'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('model controls', () => {
  it('requires explicit agreement, clears stale consent on endpoint edits and forgets the key on disable', () => {
    const router = createModelRouter()
    const modelConfig = { apiKey: 'primary', baseUrl: 'https://primary.example', model: 'main' }
    render(<ModelsPanel zh={false} router={router} modelConfig={modelConfig} />)
    fireEvent.change(screen.getByLabelText('Fallback provider'), { target: { value: 'gemini' } })
    const key = screen.getByLabelText('Fallback API key')
    fireEvent.change(key, { target: { value: 'backup' } })
    const consent = screen.getByRole('checkbox')
    const submit = screen.getByRole('button', { name: 'Enable failover' })
    expect(submit).toHaveProperty('disabled', true)
    fireEvent.click(consent)
    expect(submit).toHaveProperty('disabled', false)
    fireEvent.change(screen.getByLabelText('Fallback base URL'), { target: { value: 'https://other.example' } })
    expect(key).toHaveProperty('value', '')
    expect(consent).toHaveProperty('checked', false)
    fireEvent.change(key, { target: { value: 'backup' } })
    fireEvent.click(consent)
    fireEvent.click(submit)
    expect(router.current(modelConfig)?.fallback.model).toBe('gemini-3.5-flash')
    expect(screen.getByRole('status').textContent).toContain('Fallback enabled')
    fireEvent.click(screen.getByRole('button', { name: /Disable and forget/ }))
    expect(screen.getByLabelText('Fallback API key')).toHaveProperty('value', '')
    expect(router.current(modelConfig)).toBeUndefined()
  })

  it('labels partial prices while showing known amounts and separating requests from calls', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    await recordUsage('main', { inputTokens: 500000, outputTokens: 0, totalTokens: 500000 }, new Date(), { requests: 3, incomplete: 2 })
    await setRates('main', { input: 4, output: 6 })
    render(<UsagePanel zh />)
    expect(await screen.findByText('¥2.00')).toBeTruthy()
    expect(screen.getByText('1 次调用，0 次缺少用量')).toBeTruthy()
    expect(screen.getByText('3 次请求，2 次回执不完整')).toBeTruthy()
    expect(screen.getByText(/部分用量缺失或未定价/)).toBeTruthy()
  })

  it('shows unknown counts instead of zero and keeps tiny priced amounts visible', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    await recordUsage('missing', undefined)
    const view = render(<UsagePanel zh={false} />)
    expect(await screen.findByText('missing')).toBeTruthy()
    expect(screen.getByText('Known tokens').parentElement?.textContent).toContain('—')
    expect(screen.getByText('missing').parentElement?.textContent).toContain('— Token')
    view.unmount()
    await clearUsage()
    await recordUsage('tiny', { inputTokens: 1, outputTokens: 0, totalTokens: 1 })
    await setRates('tiny', { input: 0.001, output: 0 })
    render(<UsagePanel zh={false} />)
    expect(await screen.findByText('tiny')).toBeTruthy()
    expect(screen.getByText('<¥0.000001')).toBeTruthy()
  })

  it('shows daily metrics, applies custom rates and confirms removal before clearing', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    await recordUsage('custom · main', { inputTokens: 500000, outputTokens: 50000, totalTokens: 550000 })
    render(<UsagePanel zh />)
    expect(await screen.findByText('custom · main')).toBeTruthy()
    fireEvent.click(screen.getByText(/设置单价/))
    fireEvent.change(screen.getByLabelText('输入单价'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('输出单价'), { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: '保存单价' }))
    await screen.findByText('¥3.00')
    fireEvent.click(screen.getByRole('button', { name: '清空统计' }))
    expect((await readUsage()).rows.length).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: '确认清空' }))
    await waitFor(() => expect(screen.getByText(/还没有记录/)).toBeTruthy())
  })
})
