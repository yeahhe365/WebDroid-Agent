import { describe, expect, it } from 'vitest'
import { canCheckTextInput, prepareInputCheck } from './inputVerification'
import type { DeviceScreenTree } from './uiAutomator'

function tree(options: {
  text?: string
  focused?: boolean
  password?: boolean
  duplicate?: boolean
  packageName?: string
} = {}): DeviceScreenTree {
  const node = {
    index: 0,
    resourceId: 'app:id/search',
    packageName: options.packageName ?? 'app.example',
    className: 'android.widget.EditText',
    text: options.text ?? '',
    focused: options.focused ?? true,
    password: options.password ?? false,
    enabled: true,
    bounds: { left: 10, top: 10, right: 210, bottom: 60 },
  }
  return { nodes: options.duplicate ? [node, { ...node, index: 1 }] : [node] }
}

describe('safe text input verification', () => {
  it('allows generic text but never reads likely credentials or one-time codes', () => {
    expect(canCheckTextInput('today weather')).toBe(true)
    expect(canCheckTextInput('123456')).toBe(false)
    expect(canCheckTextInput('Bearer abcdefghijklmnop')).toBe(false)
    expect(canCheckTextInput('abcdef', true)).toBe(false)
  })

  it('only verifies an exact expected value on the same unique, focused, non-password field', () => {
    const verify = prepareInputCheck(tree({ text: 'sea' }), 'rch', false)
    expect(verify).not.toBeNull()
    expect(verify!(tree({ text: 'search' }))).toBe(true)
    expect(verify!(tree({ text: 'search', packageName: 'other.app' }))).toBe(false)
    expect(verify!(tree({ text: 'search', focused: false }))).toBe(false)
    expect(verify!(tree({ text: 'search', duplicate: true }))).toBe(false)
  })

  it('checks replacement after clear without reading sensitive values', () => {
    const verify = prepareInputCheck(tree({ text: 'old' }), 'new', true)
    expect(verify!(tree({ text: 'new' }))).toBe(true)
    expect(prepareInputCheck(tree({ password: true, text: '••••' }), 'new', true)).toBeNull()
    expect(prepareInputCheck(tree({ text: '4111111111111111' }), 'new', true)).toBeNull()
  })
})
