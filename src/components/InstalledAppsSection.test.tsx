// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstalledApp } from '../adapters/deviceTypes'
import { APP_COPY } from '../lib/appCopy'
import { InstalledAppsDialog } from './InstalledAppsSection'

afterEach(cleanup)

const copy = APP_COPY['en-US']
const apps: InstalledApp[] = [
  { packageName: 'com.android.chrome', label: 'Chrome' },
  { packageName: 'com.android.settings', label: 'Settings' },
]

function renderDialog(props: { connected: boolean; installedApps: InstalledApp[] }) {
  return render(
    <InstalledAppsDialog
      busyTask={null}
      connected={props.connected}
      copy={copy}
      installedApps={props.installedApps}
      onClose={vi.fn()}
      onLaunchInstalledApp={vi.fn()}
    />,
  )
}

describe('InstalledAppsDialog empty states', () => {
  it('asks for a device instead of claiming the phone has no apps', () => {
    renderDialog({ connected: false, installedApps: [] })

    expect(screen.getByText(copy.noInstalledAppsDisconnected)).toBeTruthy()
    expect(screen.queryByText(copy.noInstalledApps)).toBeNull()
  })

  it('says no apps were found when a connected device returns an empty list', () => {
    renderDialog({ connected: true, installedApps: [] })

    expect(screen.getByText(copy.noInstalledApps)).toBeTruthy()
    expect(screen.queryByText(copy.noInstalledAppsDisconnected)).toBeNull()
  })

  it('reports a search miss by query, whether or not the device is still connected', () => {
    renderDialog({ connected: false, installedApps: apps })

    fireEvent.change(screen.getByLabelText(copy.appSearch), { target: { value: 'zzz' } })

    expect(screen.getByText(copy.noAppSearchResults('zzz'))).toBeTruthy()
    expect(screen.queryByText(copy.noInstalledAppsDisconnected)).toBeNull()
  })

  it('keeps both locales in step', () => {
    for (const locale of ['en-US', 'zh-CN'] as const) {
      expect(APP_COPY[locale].noInstalledAppsDisconnected.trim().length).toBeGreaterThan(0)
      expect(APP_COPY[locale].noInstalledAppsDisconnected).not.toBe(APP_COPY[locale].noInstalledApps)
    }
  })
})
