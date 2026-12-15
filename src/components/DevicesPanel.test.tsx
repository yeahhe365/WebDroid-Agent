// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevicesPanel } from './DevicesPanel'

function devices() {
  return {
    activeId: 'a',
    available: [
      { name: 'Phone', serial: '1234', shortId: 'aaa111', id: 'a' },
      { name: 'Phone', serial: '5678', shortId: 'bbb222', id: 'b' },
    ],
    addDevice: vi.fn(async () => {}), selectDevice: vi.fn(async () => {}),
    removeDevice: vi.fn(async () => {}), retryCapture: vi.fn(async () => {}),
    busy: false,
    error: '',
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('DevicesPanel', () => {
  it.each([true, false])('explains connection-only access when the USB serial is unavailable (zh=%s)', zh => {
    vi.stubGlobal('navigator', { usb: new EventTarget() })
    const props = devices()
    props.available[1].serial = zh ? '' : '  '
    render(<DevicesPanel zh={zh} devices={props} />)
    const other = within(screen.getByRole('region', { name: 'Phone' }))
    expect(other.getByText(zh ? /仅本次连接可用，无法跨连接恢复任务、绑定工作流或录制回放路线/ : /resume tasks after reconnecting, bind workflows, or record and replay routes/)).toBeTruthy()
    expect(screen.getByText(zh ? '序列号 · 1234' : 'Serial · 1234')).toBeTruthy()
    fireEvent.click(other.getByRole('button', { name: zh ? '切换到此设备' : 'Select device' }))
    expect(props.selectDevice).toHaveBeenCalledWith('b')
  })

  it('distinguishes phones with identical names and routes actions to their own handles', () => {
    vi.stubGlobal('navigator', { usb: new EventTarget() })
    const props = devices()
    render(<DevicesPanel zh devices={props} />)
    const active = within(screen.getByRole('region', { name: 'Phone 1234' }))
    const other = within(screen.getByRole('region', { name: 'Phone 5678' }))
    expect(active.getByText('当前设备')).toBeTruthy()
    expect(other.getByText('待命')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '添加设备' }))
    fireEvent.click(active.getByRole('button', { name: '刷新画面' }))
    fireEvent.click(other.getByRole('button', { name: '切换到此设备' }))
    fireEvent.click(active.getByRole('button', { name: '断开连接' }))
    expect(props.addDevice).toHaveBeenCalledOnce()
    expect(props.retryCapture).toHaveBeenCalledOnce()
    expect(props.selectDevice).toHaveBeenCalledWith('b')
    expect(props.removeDevice).toHaveBeenCalledWith('a')
  })

  it('disables all controls while a command is in progress', () => {
    vi.stubGlobal('navigator', { usb: new EventTarget() })
    render(<DevicesPanel zh={false} devices={{ ...devices(), busy: true }} />)
    expect(screen.getByText('Standby')).toBeTruthy()
    for (const button of screen.getAllByRole('button')) expect(button.hasAttribute('disabled')).toBe(true)
  })

  it('explains browser requirements if WebUSB is unavailable', () => {
    vi.stubGlobal('navigator', {})
    render(<DevicesPanel zh={false} devices={{ ...devices(), available: [] }} />)
    expect(screen.getByText(/WebUSB/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add device' }).hasAttribute('disabled')).toBe(true)
  })
})
