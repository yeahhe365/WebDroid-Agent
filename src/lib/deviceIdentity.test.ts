import { describe, expect, it, vi } from 'vitest'
import { deviceIdentityKey } from './deviceIdentity'

describe('task device identity', () => {
  it('is stable across connections and distinct across phones', async () => {
    const key = await deviceIdentityKey('original-phone')
    expect(key).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(await deviceIdentityKey(' original-phone ')).toBe(key)
    expect(await deviceIdentityKey('other-phone')).not.toBe(key)
  })

  it('separates reused serials by name, vendor and Android model', async () => {
    const a = await deviceIdentityKey('same', 'Phone', { vendor: 4, model: 'A' })
    expect(await deviceIdentityKey('same', 'Phone', { model: 'A', vendor: 4 })).toBe(a)
    expect(await deviceIdentityKey('same', 'Phone', { vendor: 4, model: 'B' })).not.toBe(a)
    expect(await deviceIdentityKey('same', 'Phone', { vendor: 5, model: 'A' })).not.toBe(a)
    expect(await deviceIdentityKey('same', 'Other', { vendor: 4, model: 'A' })).not.toBe(a)
  })

  it.each(['0000000000', '0123456789ABCDEF', ' unknown ', 'N/A', '1234567890'])('limits %s to one connection', async serial => {
    const key = await deviceIdentityKey(serial, 'Phone')
    expect(key).toMatch(/^connection:/)
    expect(await deviceIdentityKey(serial, 'Phone')).not.toBe(key)
  })

  it('never matches a fresh anonymous connection, including after a digest error', async () => {
    const first = await deviceIdentityKey('')
    expect(first).toMatch(/^connection:/)
    expect(await deviceIdentityKey(' ')).not.toBe(first)
    const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(new Error('Unavailable'))
    try {
      expect(await deviceIdentityKey('original-phone')).toMatch(/^connection:/)
    } finally { digest.mockRestore() }
  })
})
