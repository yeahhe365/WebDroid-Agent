import { useReducer, useState } from 'react'
import { MODEL_PROVIDER_PRESETS, type ModelProviderPreset } from '../lib/modelProviders'
import { fallbackProblem, modelLabel, type ModelRouter } from '../lib/modelRouter'
import type { ModelConfig } from '../lib/openAiTypes'

type Props = { zh: boolean; router: ModelRouter; modelConfig: ModelConfig }

export function ModelsPanel({ zh, router, modelConfig }: Props) {
  const t = (cn: string, en: string) => zh ? cn : en
  const [provider, setProvider] = useState<ModelProviderPreset>('custom')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [consent, setConsent] = useState<ModelConfig | null>(null)
  const [, refresh] = useReducer((value) => value + 1, 0)
  const active = router.current(modelConfig)?.fallback
  const fallback = { provider, baseUrl: baseUrl.trim(), model: model.trim(), apiKey: apiKey.trim() }
  const problem = fallbackProblem(modelConfig, fallback)
  const reasons = {
    primary: t('先在设备与模型中配置主模型。', 'Configure your primary model in Device & model first.'),
    missing: t('请输入完整的备用模型配置。', 'Enter all fallback settings.'),
    url: t('请使用不含凭据和查询参数的 HTTPS 地址，或本机服务地址。', 'Use HTTPS or localhost without credentials or query parameters.'),
    key: t('备用地址与主地址不同，请使用独立密钥。', 'Use a separate key for a different endpoint.'),
    duplicate: t('主模型和备用模型相同。', 'Choose a different fallback model.'),
    model: t('请检查模型 ID，避免填入密钥或网址。', 'Check the model ID for a key or URL.'),
  }
  return <section className="studio-stack">
    <div className="studio-card studio-stack">
      <strong>{t('主模型', 'Primary')} · {modelConfig.model ? modelLabel(modelConfig) : t('未配置', 'Not configured')}</strong>
      <p className="studio-note">{t('每次先用主模型。遇到超时、限流或服务端错误时，当前请求可切换一次。取消、认证失败和回复不完整时不会切换。', 'Each request starts with the primary model. A timeout, rate limit or server error can trigger one switch. Cancellation, authentication errors and incomplete replies stop that request.')}</p>
    </div>
    {active ? <div className="studio-card studio-stack">
      <strong role="status">{t('备用模型已启用', 'Fallback enabled')} · {modelLabel(active)}</strong>
      <span>{active.baseUrl}</span>
      <button type="button" onClick={() => { router.clear(); refresh() }}>{t('停用并清除备用密钥', 'Disable and forget fallback key')}</button>
    </div> : <form className="studio-stack" onSubmit={(event) => {
      event.preventDefault()
      if (problem || consent !== modelConfig || !router.authorize(modelConfig, fallback)) return
      setApiKey('')
      setConsent(null)
    }}>
      <div className="studio-grid">
        <label className="studio-stack">{t('备用服务', 'Fallback provider')}
          <select value={provider} onChange={(e) => {
            const value = e.target.value as ModelProviderPreset
            const preset = MODEL_PROVIDER_PRESETS[value]
            setProvider(value)
            setModel(preset?.model ?? '')
            setBaseUrl(preset?.baseUrl ?? '')
            setApiKey('')
            setConsent(null)
          }}>
            <option value="custom">{t('自定义 · OpenAI 兼容', 'Custom · OpenAI compatible')}</option>
            <option value="openai">OpenAI Responses</option>
            <option value="gemini">Gemini</option>
            <option value="qwen">Qwen</option>
          </select>
        </label>
        <label className="studio-stack">{t('模型 ID', 'Model ID')}
          <input value={model} required maxLength={128} spellCheck={false} onChange={(e) => { setModel(e.target.value); setConsent(null) }} />
        </label>
      </div>
      <label className="studio-stack">{t('备用服务地址', 'Fallback base URL')}
        <input type="url" value={baseUrl} placeholder="https://example.com/v1" required spellCheck={false}
          onChange={(e) => { setBaseUrl(e.target.value); setApiKey(''); setConsent(null) }} />
      </label>
      <label className="studio-stack">{t('备用密钥', 'Fallback API key')}
        <input type="password" autoComplete="new-password" value={apiKey} required onChange={(e) => { setApiKey(e.target.value); setConsent(null) }} />
      </label>
      {problem && (problem !== 'missing' || (model && baseUrl && apiKey)) && <p role="alert">{reasons[problem]}</p>}
      <label className="studio-row" style={{ flexWrap: 'nowrap' }}>
        <input type="checkbox" checked={consent === modelConfig} disabled={!!problem} onChange={(e) => setConsent(e.target.checked ? modelConfig : null)} />
        <span>{t('允许将任务内容、相关对话和截图转发给上述备用服务。', 'Allow sending tasks, relevant chat history and screenshots to this fallback service.')}</span>
      </label>
      <div className="studio-row"><button type="submit" className="primary" disabled={!!problem || consent !== modelConfig}>{t('启用自动切换', 'Enable failover')}</button></div>
    </form>}
    <p className="studio-note">{t('备用密钥仅存在于此页面的内存中。刷新、关闭页面或切换主模型后，请重新授权。', 'The fallback key stays in this page’s memory. Authorize again after reloading, closing the tab or changing the primary model.')}</p>
  </section>
}
