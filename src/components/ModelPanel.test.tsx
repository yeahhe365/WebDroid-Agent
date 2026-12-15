// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import { ModelPanel } from './ModelPanel'

vi.mock('../lib/openAiRuntimeConfig', () => ({ OPENAI_PROXY_URL: '/api/openai/chat/completions' }))

type ModelPanelProps = Parameters<typeof ModelPanel>[0]

function createModelPanelProps(overrides: Partial<ModelPanelProps> = {}): ModelPanelProps {
  const props: ModelPanelProps = {
    actionProtocol: 'webdroid_json',
    copy: APP_COPY['en-US'],
    modelConfig: {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'agent-model',
    },
    onActionProtocolChange: vi.fn(),
    onModelConfigChange: vi.fn(),
    onStreamResponsesChange: vi.fn(),
    streamResponses: false,
  }

  return { ...props, ...overrides }
}

describe('ModelPanel', () => {
  afterEach(() => {
    cleanup()
  })

  it('shows the configured transport even when settings are collapsed and keeps Gemini direct', () => {
    const props = createModelPanelProps()
    const { rerender } = render(<ModelPanel {...props} />)
    expect(screen.getByText('Via proxy').closest('summary')).toBeTruthy()
    rerender(<ModelPanel {...props} modelConfig={{ ...props.modelConfig, provider: 'gemini' }} />)
    expect(screen.getByText('Direct').closest('summary')).toBeTruthy()
    expect(screen.queryByText('Via proxy')).toBeNull()
  })

  it('cancels stale tests and ignores late results when changing models', async () => {
    let finishFirst!: (result: { ok: boolean; message: string }) => void
    const onTestConnection = vi.fn<NonNullable<ModelPanelProps['onTestConnection']>>()
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve }))
      .mockResolvedValueOnce({ ok: true, message: 'second-model' })
    const props = createModelPanelProps({ onTestConnection })
    const { rerender } = render(<ModelPanel {...props} />)
    fireEvent.click(screen.getByText('Model settings'))
    fireEvent.click(screen.getByText(props.copy.modelTestConnection))
    expect(screen.getByText(props.copy.modelTestTesting).hasAttribute('disabled')).toBe(true)

    rerender(<ModelPanel {...props} modelConfig={{ ...props.modelConfig, model: 'second-model' }} />)
    expect(onTestConnection.mock.calls[0][0]?.aborted).toBe(true)
    fireEvent.click(screen.getByText(props.copy.modelTestConnection))
    const success = await screen.findByText('Connected: second-model')

    await act(async () => finishFirst({ ok: false, message: 'old failure' }))
    expect(success.textContent).toBe('Connected: second-model')
    rerender(<ModelPanel {...props} />)
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('allows a retry after the connection handler throws and cancels it on close', async () => {
    const onTestConnection = vi.fn<NonNullable<ModelPanelProps['onTestConnection']>>()
      .mockRejectedValueOnce(new Error('Service unavailable'))
      .mockImplementationOnce(() => new Promise(() => {}))
    const props = createModelPanelProps({ onTestConnection })
    const { unmount } = render(<ModelPanel {...props} />)
    fireEvent.click(screen.getByText('Model settings'))
    fireEvent.click(screen.getByText(props.copy.modelTestConnection))
    expect(await screen.findByText('Connection failed: Service unavailable')).toBeTruthy()

    fireEvent.click(screen.getByText(props.copy.modelTestConnection))
    expect(onTestConnection.mock.calls[1][0]?.aborted).toBe(false)
    unmount()
    expect(onTestConnection.mock.calls[1][0]?.aborted).toBe(true)
  })

  it('does not claim Ready for a Base URL that cannot be used', () => {
    // The panel used to show Ready for anything non-empty, and the run then refused to
    // start — the two disagreed about the same field.
    const { rerender } = render(<ModelPanel {...createModelPanelProps()} />)
    expect(screen.getByText(APP_COPY['en-US'].modelConfigurationReadyShort)).toBeTruthy()

    rerender(
      <ModelPanel
        {...createModelPanelProps({
          modelConfig: { baseUrl: 'api.example.com/v1', apiKey: 'sk-test', model: 'agent-model' },
        })}
      />,
    )

    expect(screen.queryByText(APP_COPY['en-US'].modelConfigurationReadyShort)).toBeNull()
    expect(screen.getByText(APP_COPY['en-US'].modelConfigurationRequiredNextShort)).toBeTruthy()
    expect(screen.getByText(new RegExp(APP_COPY['en-US'].modelBaseUrlInvalid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeTruthy()
  })

  it('offers both WebDroid JSON coordinate protocols', () => {
    render(<ModelPanel {...createModelPanelProps()} />)

    fireEvent.click(screen.getByText('Model settings'))
    const protocolSelect = screen.getByLabelText(/action protocol/i)

    expect(within(protocolSelect).getByRole('option', { name: 'WebDroid JSON' })).toBeTruthy()
    expect(
      within(protocolSelect).getByRole('option', {
        name: 'WebDroid Normalized JSON (0-1000)',
      }),
    ).toBeTruthy()
  })

  it('surfaces missing required model fields before the settings form', () => {
    render(
      <ModelPanel
        {...createModelPanelProps({
          modelConfig: {
            baseUrl: 'https://api.example.com/v1',
            apiKey: '',
            model: 'agent-model',
          },
        })}
      />,
    )

    // C-style: header badge carries the short status tone, help line spells out the missing field.
    const headingBadge = document.querySelector('.config-section-badge.warning') as HTMLElement
    expect(headingBadge).toBeTruthy()
    expect(headingBadge.textContent).toContain('Setup')
    expect(headingBadge.textContent).toContain('agent-model')
    expect(
      screen.getByText('API Key is required before the agent can run.'),
    ).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByLabelText(/^api key$/i).closest('label, .api-key-setting')?.className).toContain(
      'missing',
    )
  })

  it('shows a clear ready state when model configuration is complete', () => {
    render(<ModelPanel {...createModelPanelProps()} />)

    const headingBadge = document.querySelector('.config-section-badge.ready') as HTMLElement
    expect(headingBadge).toBeTruthy()
    expect(headingBadge.textContent).toContain('Ready')
    expect(headingBadge.textContent).not.toContain('Required next')
    expect(headingBadge.textContent).toContain('agent-model')
    // The action protocol is still available inside the settings form.
    fireEvent.click(screen.getByText('Model settings'))
    expect(screen.getByLabelText(/action protocol/i)).toBeTruthy()
    expect(screen.queryByText(/is required before the agent can run/)).toBeNull()
  })

  it('keeps the section badge short with no separate verbose status card', () => {
    render(<ModelPanel {...createModelPanelProps()} />)

    const headingBadge = document.querySelector('.config-section-badge.ready') as HTMLElement
    expect(headingBadge.textContent).toBe('agent-model·Ready')
    expect(headingBadge.textContent).not.toBe('Ready to run')
    expect(screen.queryByRole('status', { name: 'Model configuration status' })).toBeNull()
  })

  it('lets only the model name truncate so the Ready/Setup status never disappears', () => {
    // The badge is a clipped flex box. With the name and status as bare text, a long
    // model name pushed the status out and left a dangling dot.
    render(
      <ModelPanel
        {...createModelPanelProps({
          modelConfig: {
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-test',
            model: 'a-very-long-model-name-that-cannot-fit-in-the-badge',
          },
        })}
      />,
    )

    const badge = document.querySelector('.config-section-badge') as HTMLElement
    expect(badge.querySelector('.config-section-badge-name')?.textContent).toBe(
      'a-very-long-model-name-that-cannot-fit-in-the-badge',
    )
    expect(badge.querySelector('.config-section-badge-status')?.textContent).toBe('Ready')
    expect(document.querySelector('.config-section-heading--model')).toBeTruthy()
  })

  it('labels provider choices including official OpenAI, compatible, and Qwen', () => {
    render(<ModelPanel {...createModelPanelProps()} />)

    fireEvent.click(screen.getByText('Model settings'))
    const providerSelect = screen.getByLabelText(/provider/i)

    expect(within(providerSelect).getByRole('option', { name: 'OpenAI' })).toBeTruthy()
    expect(within(providerSelect).getByRole('option', { name: 'OpenAI Compatible' })).toBeTruthy()
    expect(within(providerSelect).getByRole('option', { name: 'Qwen' })).toBeTruthy()
  })

  it('ignores invalid action protocol select values', () => {
    const onActionProtocolChange = vi.fn()
    render(<ModelPanel {...createModelPanelProps({ onActionProtocolChange })} />)

    fireEvent.click(screen.getByText('Model settings'))
    fireEvent.change(screen.getByLabelText(/action protocol/i), {
      target: { value: 'invalid-protocol' },
    })

    expect(onActionProtocolChange).not.toHaveBeenCalled()
  })

  it('applies the Qwen provider preset without changing the API key', () => {
    const onModelConfigChange = vi.fn()
    render(<ModelPanel {...createModelPanelProps({ onModelConfigChange })} />)

    fireEvent.click(screen.getByText('Model settings'))
    fireEvent.change(screen.getByLabelText(/provider/i), {
      target: { value: 'qwen' },
    })

    expect(onModelConfigChange).toHaveBeenCalledWith(
      'baseUrl',
      'https://dashscope.aliyuncs.com/compatible-mode/v1',
    )
    expect(onModelConfigChange).toHaveBeenCalledWith('model', 'qwen3.7-plus')
    expect(onModelConfigChange).toHaveBeenCalledWith('provider', 'qwen')
    expect(onModelConfigChange).toHaveBeenCalledWith('reasoningEffort', undefined)
    expect(onModelConfigChange).toHaveBeenCalledWith('qwenThinkingEnabled', true)
    expect(onModelConfigChange).toHaveBeenCalledWith('qwenThinkingBudget', 300)
    expect(onModelConfigChange).not.toHaveBeenCalledWith('apiKey', expect.anything())
  })

  it('applies the official OpenAI provider preset with GPT-5.6 Responses defaults', () => {
    const onModelConfigChange = vi.fn()
    render(<ModelPanel {...createModelPanelProps({ onModelConfigChange })} />)

    fireEvent.click(screen.getByText('Model settings'))
    fireEvent.change(screen.getByLabelText(/provider/i), {
      target: { value: 'openai' },
    })

    expect(onModelConfigChange).toHaveBeenCalledWith('baseUrl', 'https://api.openai.com/v1')
    expect(onModelConfigChange).toHaveBeenCalledWith('model', 'gpt-5.6')
    expect(onModelConfigChange).toHaveBeenCalledWith('provider', 'openai')
    expect(onModelConfigChange).toHaveBeenCalledWith('openaiReasoningMode', 'standard')
    expect(onModelConfigChange).toHaveBeenCalledWith('openaiReasoningSummary', undefined)
    expect(onModelConfigChange).not.toHaveBeenCalledWith('apiKey', expect.anything())
  })

  it('shows OpenAI official reasoning controls for the openai preset', () => {
    const onModelConfigChange = vi.fn()
    render(
      <ModelPanel
        {...createModelPanelProps({
          modelConfig: {
            baseUrl: 'https://api.openai.com/v1',
            apiKey: 'sk-test',
            model: 'gpt-5.6',
            provider: 'openai',
            reasoningEffort: 'high',
            openaiReasoningMode: 'standard',
          },
          onModelConfigChange,
        })}
      />,
    )

    fireEvent.click(screen.getByText('Model settings'))

    expect(
      screen.getByText(/Uses the official OpenAI Responses API for GPT-5.6/i),
    ).toBeTruthy()

    const effort = screen.getByLabelText(/thinking depth/i) as HTMLSelectElement
    expect(effort.value).toBe('high')
    expect(within(effort).queryByRole('option', { name: 'Minimal' })).toBeNull()
    expect(within(effort).getByRole('option', { name: 'Max' })).toBeTruthy()

    fireEvent.change(screen.getByLabelText(/reasoning mode/i), {
      target: { value: 'pro' },
    })
    expect(onModelConfigChange).toHaveBeenCalledWith('openaiReasoningMode', 'pro')

    fireEvent.change(screen.getByLabelText(/reasoning summary/i), {
      target: { value: 'auto' },
    })
    expect(onModelConfigChange).toHaveBeenCalledWith('openaiReasoningSummary', 'auto')
  })

  it('clears the provider when switching back to custom settings', () => {
    const onModelConfigChange = vi.fn()
    render(
      <ModelPanel
        {...createModelPanelProps({
          modelConfig: {
            baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            apiKey: 'sk-test',
            model: 'qwen3.7-plus',
            provider: 'qwen',
            qwenThinkingEnabled: true,
            qwenThinkingBudget: 300,
          },
          onModelConfigChange,
        })}
      />,
    )

    fireEvent.click(screen.getByText('Model settings'))
    fireEvent.change(screen.getByLabelText(/provider/i), {
      target: { value: 'custom' },
    })

    expect(onModelConfigChange).toHaveBeenCalledWith('provider', 'custom')
    expect(onModelConfigChange).not.toHaveBeenCalledWith('baseUrl', expect.anything())
    expect(onModelConfigChange).not.toHaveBeenCalledWith('model', expect.anything())
  })

  it('shows Qwen thinking controls instead of generic thinking depth for the Qwen preset', () => {
    const onModelConfigChange = vi.fn()
    render(
      <ModelPanel
        {...createModelPanelProps({
          modelConfig: {
            baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            apiKey: 'sk-test',
            model: 'qwen3.7-plus',
            provider: 'qwen',
            qwenThinkingEnabled: true,
            qwenThinkingBudget: 300,
          },
          onModelConfigChange,
        })}
      />,
    )

    fireEvent.click(screen.getByText('Model settings'))

    expect(screen.queryByLabelText(/thinking depth/i)).toBeNull()

    const thinkingMode = screen.getByLabelText(/thinking mode/i) as HTMLInputElement
    expect(thinkingMode.checked).toBe(true)

    const thinkingBudget = screen.getByLabelText(/thinking budget/i) as HTMLInputElement
    expect(thinkingBudget.value).toBe('300')

    fireEvent.click(thinkingMode)
    expect(onModelConfigChange).toHaveBeenCalledWith('qwenThinkingEnabled', false)

    fireEvent.change(thinkingBudget, { target: { value: '8192' } })
    expect(onModelConfigChange).toHaveBeenCalledWith('qwenThinkingBudget', 8192)
  })

  it('hides the Qwen thinking budget when Qwen thinking is disabled', () => {
    render(
      <ModelPanel
        {...createModelPanelProps({
          modelConfig: {
            baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            apiKey: 'sk-test',
            model: 'qwen3.7-plus',
            provider: 'qwen',
            qwenThinkingEnabled: false,
            qwenThinkingBudget: 300,
          },
        })}
      />,
    )

    fireEvent.click(screen.getByText('Model settings'))

    expect((screen.getByLabelText(/thinking mode/i) as HTMLInputElement).checked).toBe(false)
    expect(screen.queryByLabelText(/thinking budget/i)).toBeNull()
  })

  it('names model settings fields for browser form diagnostics', () => {
    render(<ModelPanel {...createModelPanelProps()} />)

    fireEvent.click(screen.getByText('Model settings'))

    const form = document.querySelector('.model-settings-form')
    const providerSelect = screen.getByLabelText(/^provider$/i)
    const baseUrlInput = screen.getByLabelText(/^base url$/i)
    const apiKeyInput = screen.getByLabelText(/^api key$/i)
    const modelInput = screen.getByLabelText(/^model$/i)
    const reasoningSelect = screen.getByLabelText(/thinking depth/i)
    const actionProtocolSelect = screen.getByLabelText(/action protocol/i)
    const streamCheckbox = screen.getByLabelText(/stream model responses/i)

    expect(form?.contains(apiKeyInput)).toBe(true)
    for (const field of [
      providerSelect,
      baseUrlInput,
      apiKeyInput,
      modelInput,
      reasoningSelect,
      actionProtocolSelect,
      streamCheckbox,
    ]) {
      expect(field.getAttribute('id')).toBeTruthy()
      expect(field.getAttribute('name')).toBeTruthy()
    }
  })
})
