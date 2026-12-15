import { useEffect, useState } from 'react'
import { clearUsage, readUsage, setRates, subscribeUsage, summarizeUsage, type UsageData } from '../lib/usageStats'
import '../styles/usage-stats.css'

const number = (n: number, missing = 0) => !n && missing ? '—' : n.toLocaleString()
const money = (cost: number) => cost > 0 && cost < 1e-6 ? '<¥0.000001' : `¥${cost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`

export function UsagePanel({ zh }: { zh: boolean }) {
  const t = (cn: string, en: string) => zh ? cn : en
  const [data, setData] = useState<UsageData | null>(null)
  const [days, setDays] = useState(7)
  const [clearing, setClearing] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    let version = 0
    let timer = 0
    function refresh() {
      const now = Date.now()
      window.clearTimeout(timer)
      timer = window.setTimeout(refresh, new Date(now).setHours(24, 0, 0, 0) - now)
      const current = ++version
      void readUsage().then(next => { if (current === version) setData(next) })
    }
    refresh()
    const unsubscribe = subscribeUsage(refresh)
    return () => { version++; window.clearTimeout(timer); unsubscribe() }
  }, [])

  if (!data) return <p role="status">{t('正在读取用量…', 'Loading usage…')}</p>
  const { models, totals, daily } = summarizeUsage(data, days)
  const max = daily.reduce((value, day) => Math.max(value, day.totalTokens), 1)
  return <section className="studio-stack usage-stats">
    <div className="studio-row">
      <strong>{t('模型调用', 'Model calls')}</strong>
      <select aria-label={t('统计范围', 'Date range')} value={days} onChange={(e) => setDays(Number(e.target.value))}>
        <option value={1}>{t('今天', 'Today')}</option>
        <option value={7}>{t('近 7 天', 'Last 7 days')}</option>
        <option value={30}>{t('近 30 天', 'Last 30 days')}</option>
        <option value={0}>{t('全部', 'All time')}</option>
      </select>
    </div>
    <div className="studio-grid">
      <div className="studio-card usage-metric">
        <span>{t('已知 Token', 'Known tokens')}</span><strong>{number(totals.tokens, totals.missing)}</strong>
        <small>{t(`${totals.calls} 次调用，${totals.missing} 次缺少用量`, `${totals.calls} calls · ${totals.missing} without usage`)}</small>
        <small>{t(`${totals.legacy ? '至少 ' : ''}${totals.requests} 次请求，${totals.incomplete} 次回执不完整`, `${totals.legacy ? 'At least ' : ''}${totals.requests} requests · ${totals.incomplete} incomplete reports`)}</small>
      </div>
      <div className="studio-card usage-metric">
        <span>{t('预估费用', 'Estimated cost')}</span><strong>{totals.priced ? money(totals.cost) : '—'}</strong>
        <small>{totals.partial ? t('部分用量缺失或未定价', 'Incomplete usage or rates') : t('按当前单价估算', 'Based on current rates')}</small>
      </div>
    </div>
    {data.volatile && <p role="alert">{t('本地存储受限，统计可能不完整。临时用量在刷新后丢失。', 'Storage is limited. Usage may be incomplete. Temporary records expire on reload.')}</p>}
    {totals.legacy && <p className="studio-note">{t('旧记录未区分重试，部分用量可能未计入。', 'Older records omit retries and may undercount usage.')}</p>}
    {!models.length && <p className="studio-note">{t('这段时间还没有记录。运行一次 AI 任务后即可查看每日用量、设置模型单价。', 'No calls in this period. Run an AI task to see daily usage and set rates.')}</p>}
    {daily.length > 0 && <div className="studio-card studio-stack">
      <strong>{t('每日已知用量', 'Daily known tokens')}</strong>
      <div className="usage-trend">{daily.map(row => <div key={row.day}>
        <time>{row.day}</time>
        <span aria-hidden="true"><i style={{ width: `${row.totalTokens / max * 100}%` }} /></span>
        <b>{number(row.totalTokens, row.missing)}</b>
      </div>)}</div>
    </div>}
    {models.length > 0 && <strong>{t('按模型统计', 'By model')}</strong>}
    {models.map(row => <div className="studio-card studio-stack" key={row.model}>
      <div className="studio-row"><strong>{row.model}</strong><b>{number(row.totalTokens, row.missing)} Token</b></div>
      <p className="studio-note">{t('输入', 'In')} {number(row.inputTokens, row.incomplete || row.missing)} · {t('输出', 'Out')} {number(row.outputTokens, row.incomplete || row.missing)} · {t(`${row.calls} 次调用`, `${row.calls} calls`)}{row.cost !== null ? ` · ${money(row.cost)}` : ''}</p>
      {!!row.incomplete && <small>{t(`${row.incomplete} 次请求用量不完整，仅统计已知值。`, `${row.incomplete} incomplete reports. Only known counts are included.`)}</small>}
      <details>
        <summary>{t('设置单价（元 / 百万 Token）', 'Rates (CNY / 1M tokens)')}</summary>
        <form className="studio-stack" key={`${row.rate?.input}/${row.rate?.output}`} onSubmit={async (e) => {
          e.preventDefault()
          const fields = new FormData(e.currentTarget)
          const container = e.currentTarget.closest('details')
          try {
            await setRates(row.model, { input: Number(fields.get('input')), output: Number(fields.get('output')) })
            if (container) container.open = false
            setError(false)
          } catch { setError(true) }
        }}>
          <div className="studio-grid">
            <label className="studio-stack">{t('输入单价', 'Input rate')}<input type="number" min="0" max="1000000000" step="any" name="input" defaultValue={row.rate?.input} required /></label>
            <label className="studio-stack">{t('输出单价', 'Output rate')}<input type="number" min="0" max="1000000000" step="any" name="output" defaultValue={row.rate?.output} required /></label>
          </div>
          <div className="studio-row"><button className="primary" type="submit">{t('保存单价', 'Save rates')}</button>
            {row.rate && <button type="button" onClick={() => void setRates(row.model, null).then(() => setError(false), () => setError(true))}>{t('移除单价', 'Remove rates')}</button>}
          </div>
        </form>
      </details>
    </div>)}
    <p className="studio-note">{t('按本地日期、服务类型和模型名汇总。主备模型分别计次，请求数包含重试。仅按当前单价估算已知输入和输出，修改单价会重算历史费用。', 'Grouped by local date, provider and model. Primary and fallback calls count separately. Requests include retries. Current rates apply to known input and output, including past calls.')}</p>
    {error && <p role="alert">{t('无法更新，请检查浏览器存储后重试。', 'Update failed. Check browser storage and retry.')}</p>}
    {data.rows.length > 0 && <div className="studio-row">{clearing ? <>
      <span>{t('清空所有日期的用量？单价会保留。', 'Clear usage for all dates? Rates will be kept.')}</span>
      <button type="button" onClick={() => setClearing(false)}>{t('取消', 'Cancel')}</button>
      <button type="button" onClick={() => void clearUsage().then(() => { setClearing(false); setError(false) }, () => setError(true))}>{t('确认清空', 'Confirm clear')}</button>
    </> : <button type="button" onClick={() => setClearing(true)}>{t('清空统计', 'Clear usage')}</button>}</div>}
  </section>
}
