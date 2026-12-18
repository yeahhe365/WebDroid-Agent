import type { DeviceInfo } from '../adapters/deviceTypes'

// Factory placeholders are frequently reused even by different models.
const placeholder = /^(?:unknown|none|null|n\/?a|default|android|serial(?:number)?|0+|f{6,}|0123456789(?:abcdef)?|1234567890(?:abcdef)?|123456789|12345678|emulator-\d+)$/i

/**
 * True when the serial is unique enough to tell two phones apart. Vendor
 * fallbacks such as an empty string or "unknown" are shared by every phone
 * of that model, so they must never be used for de-duplication.
 */
export function isStableDeviceSerial(serial: string): boolean {
  const trimmed = serial.trim()
  return trimmed.length > 0 && !placeholder.test(trimmed)
}

// Compute once per USB connection, before exposing the phone to the runner.
// A picker slot or USB product ID can be reused by a different phone.
export async function deviceIdentityKey(serial: string, name = '', hardware?: DeviceInfo['hardware']) {
  serial = serial.trim()
  if (isStableDeviceSerial(serial) && globalThis.crypto?.subtle) {
    try {
      // The USB product ID can change when enabling file transfer.
      const { vendor, model, product, device } = hardware ?? {}
      const identity = JSON.stringify([serial, name.trim(), vendor, model, product, device])
      const bytes = new TextEncoder().encode(`webdroid/task/2/${identity}`)
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      return 'sha256:' + Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('')
    } catch { /* If a stable key is unavailable, restrict this task to this connection. */ }
  }
  return `connection:${crypto.randomUUID()}`
}
