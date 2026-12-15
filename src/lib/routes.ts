import { containsSensitiveData } from './sensitiveFilter'

// Only store navigation, never arbitrary actions, raw taps, screenshots or input.
export type Target = { kind: 'tap'; label: string; key: string } | { kind: 'launch'; app: string } |
  { kind: 'home' | 'back' } | { kind: 'scroll'; up: boolean; key: string }
export type RouteStep = { before: string; after: string; source: string; target: Target }
export type Route = { id: string; title: string; device: string; steps: RouteStep[] }
export const ROUTES_KEY = 'webdroid.routes.v1'
export const ROUTE_LIMIT = 40
export const packageName = /^[A-Za-z][\w]*(?:\.[\w]+)+$/
const isHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const sensitive = /(?:确认|提交|确定|支付|购买|开通|转账|收款|付款|领券|下单|发送|拨打|分享|删除|移除|清除|重置|授权|同意|允许|安装|取消订单|发布|回复|结算|继续|接受|更改|修改|重启|拨号|注册|订阅|登录|验证码|密码|解锁|添加|保存|退出|\b(?:yes|ok|confirm|submit|pay|buy|purchase|send|transfer|order now|call|share|publish|post|remove|delete|reset|allow|accept|install|subscribe|unlock|save|enable|disable|sign out|log out|register|reply|checkout|continue|cancel|agree|restart|update|change|edit|upload)\b)/iu

export function safeRouteText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 80 &&
    !containsSensitiveData(value) && !/[\p{Cf}\p{Cc}@]|\d(?:[\s-]*\d){3}|https?:/iu.test(value.normalize('NFKC'))
}

export function navigable(value: unknown): value is string {
  return safeRouteText(value) && !sensitive.test(value.normalize('NFKC'))
}

export async function routeHash(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('')
}

export function validRoute(route: Route): boolean {
  return Boolean(route && safeRouteText(route.title) && typeof route.id === 'string' && route.id &&
    isHash(route.device) && Array.isArray(route.steps) && route.steps.length && route.steps.length <= ROUTE_LIMIT &&
    route.steps.every((step, index) => {
      if (!step || typeof step.source !== 'string' || !packageName.test(step.source) || !isHash(step.before) || !isHash(step.after) ||
        step.before === step.after || (index && route.steps[index - 1].after !== step.before)) return false
      const t = step.target
      switch (t?.kind) {
        case 'home': case 'back': return true
        case 'tap': return navigable(t.label) && isHash(t.key)
        case 'launch': return typeof t.app === 'string' && packageName.test(t.app)
        case 'scroll': return typeof t.up === 'boolean' && isHash(t.key)
        default: return false
      }
    }))
}

export function loadRoutes(): Route[] | null {
  try {
    const data = JSON.parse(localStorage.getItem(ROUTES_KEY) ?? '[]')
    return Array.isArray(data) && data.every(validRoute) ? data : null
  } catch { return null }
}

// Replace a route only if another tab hasn't changed that same record.
export function changeRoute(original: Route | undefined, next?: Route) {
  const rows = loadRoutes()
  const id = original?.id ?? next?.id
  if (!rows || (next && !validRoute(next)) ||
      JSON.stringify(rows.find((r) => r.id === id)) !== JSON.stringify(original)) return false
  const updated = rows.filter((r) => r.id !== id)
  if (next) updated.unshift(next)
  try { localStorage.setItem(ROUTES_KEY, JSON.stringify(updated)) } catch { return false }
  return true
}
