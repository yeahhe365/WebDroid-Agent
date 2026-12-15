import { sensitiveCategory } from '../lib/sensitiveFilter'
import type { DeviceScreenTree, ScreenTreeNode } from './uiAutomator'

// No text is retained beyond a single write. Be conservative when a field is
// redacted, its purpose is unclear, or multiple nodes have the same identity.
const PRIVATE_FIELD = /password|passwd|passcode|secret|otp|verification|security.?code|token|api.?key|captcha|cvv|cvc|card.?number|(?:^|[^a-z])pin(?:[^a-z]|$)|密码|口令|验证码|校验码|动态码|密钥|银行卡|安全码/i

export function canCheckTextInput(text: string, sensitive?: boolean) {
  if (sensitive || !text || sensitiveCategory(text)) return false
  const normalized = text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return !PRIVATE_FIELD.test(normalized) && !/^\d{4,8}$/.test(normalized.replace(/[\s-]/g, '')) &&
    !/^[*•●]+$/.test(normalized.trim())
}

function focusedField(tree: DeviceScreenTree) {
  const focused = tree.nodes.filter((node) => node.focused)
  if (focused.length !== 1) return null
  const node = focused[0]
  const { resourceId, packageName, className, bounds } = node
  if (!resourceId || !packageName || !className?.endsWith('EditText') || !bounds ||
    ![bounds.left, bounds.top, bounds.right, bounds.bottom].every(Number.isFinite) ||
    bounds.right <= bounds.left || bounds.bottom <= bounds.top ||
    node.password !== false || node.enabled === false ||
    PRIVATE_FIELD.test(`${resourceId} ${node.contentDescription ?? ''}`) ||
    tree.nodes.some((other) => other !== node && other.packageName === packageName &&
      other.resourceId === resourceId)) return null
  return node
}

function sameField(a: ScreenTreeNode, b: ScreenTreeNode) {
  return a.resourceId === b.resourceId && a.packageName === b.packageName &&
    a.className === b.className && a.bounds?.left === b.bounds?.left &&
    a.bounds?.right === b.bounds?.right && a.bounds?.top === b.bounds?.top &&
    a.bounds?.bottom === b.bounds?.bottom
}

/** An acknowledgement can be recovered only from a change on the same field. */
export function prepareInputCheck(tree: DeviceScreenTree, text: string, clear: boolean) {
  const before = focusedField(tree)
  if (!before || !canCheckTextInput(text) || (before.text && !canCheckTextInput(before.text))) return null
  const expected = clear ? text : (before.text ?? '') + text
  if (expected === before.text || !canCheckTextInput(expected)) return null
  return (next: DeviceScreenTree) => {
    const after = focusedField(next)
    return Boolean(after && sameField(before, after) && after.text === expected)
  }
}
