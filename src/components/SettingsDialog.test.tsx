// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import { AppProvider } from './AppContext'
import { SettingsDialog } from './SettingsDialog'

afterEach(cleanup)

function renderSettings() {
  const onMaxStepsChange = vi.fn()
  const renderAt = (maxSteps: number) => (
    <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
      <SettingsDialog
        appCardsJson="{}"
        appCardsJsonError={null}
        copy={APP_COPY['en-US']}
        customToolsJson="{}"
        customToolsJsonError={null}
        disabledActionTools={[]}
        languageMode="en-US"
        maxSteps={maxSteps}
        taskNotificationsEnabled
        onAppCardsJsonChange={vi.fn()}
        onCustomToolsJsonChange={vi.fn()}
        onDisabledActionToolsChange={vi.fn()}
        onLanguageModeChange={vi.fn()}
        onClearChatHistory={vi.fn()}
        onClearRunLog={vi.fn()}
        onClose={vi.fn()}
        onExportChatHistory={vi.fn()}
        onExportSettings={vi.fn()}
        onExportTrajectory={vi.fn()}
        onImportChatHistory={vi.fn()}
        onImportSettings={vi.fn()}
        onMaxStepsChange={onMaxStepsChange}
        onResetAppCards={vi.fn()}
        onSecretRecordsJsonChange={vi.fn()}
        onTaskNotificationsEnabledChange={vi.fn()}
        onThemeModeChange={vi.fn()}
        repositoryStats={null}
        repositoryStatsStatus="idle"
        storageEstimate={null}
        storageEstimateStatus="idle"
        secretRecordsJson="{}"
        secretRecordsJsonError={null}
        themeMode="system"
      />
    </AppProvider>
  )
  const view = render(renderAt(8))
  return { onMaxStepsChange, rerenderWithMaxSteps: (maxSteps: number) => view.rerender(renderAt(maxSteps)) }
}

describe('SettingsDialog keyboard navigation', () => {
  it('commits max steps on Enter without dropping focus and continues by Tab', () => {
    const { onMaxStepsChange } = renderSettings()
    const input = screen.getByRole('spinbutton')
    input.focus()

    fireEvent.change(input, { target: { value: '11' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onMaxStepsChange).toHaveBeenCalledOnce()
    expect(onMaxStepsChange).toHaveBeenCalledWith(11)
    expect(document.activeElement).toBe(input)
    expect(input).toHaveProperty('value', '11')

    fireEvent.keyDown(window, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Task notifications' }))
  })

  it('syncs a committed value from props without replacing the focused input', () => {
    const { rerenderWithMaxSteps } = renderSettings()
    const input = screen.getByRole('spinbutton')
    input.focus()

    fireEvent.change(input, { target: { value: '12' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(document.activeElement).toBe(input)
    expect(input).toHaveProperty('value', '12')

    rerenderWithMaxSteps(12)
    expect(screen.getByRole('spinbutton')).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(input).toHaveProperty('value', '12')
  })
})
