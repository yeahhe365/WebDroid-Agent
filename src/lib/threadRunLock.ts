// A second tab must never wait to replay an old user action. IndexedDB still
// checks the saved revision, including in browsers without Web Locks.
export function withThreadRunLock<T>(id: string, action: () => Promise<T>, onBusy: () => T | Promise<T>): Promise<T> {
  if (!globalThis.navigator?.locks?.request) return action()
  return navigator.locks.request(`webdroid/thread/${id}`, { ifAvailable: true }, lock => lock ? action() : onBusy())
}
