export function isWebUsbSupported() {
  return typeof navigator !== 'undefined' &&
    'usb' in navigator &&
    (navigator as Navigator & { usb?: unknown }).usb != null
}
