export type TaskNotificationPayload = {
  title: string
  detail?: string
}

export function isTaskNotificationSupported() {
  return typeof globalThis.Notification === 'function'
}

type PageActivityDocument = Pick<Document, 'visibilityState' | 'hasFocus'>

/**
 * True only when we can positively say the user is looking at this page right now.
 *
 * A task notification exists to say "it finished while you were elsewhere", so it is
 * noise when the tab is already in front of them. Two signals are needed:
 * `visibilityState` is only `hidden` for a background tab or a minimized window,
 * while `hasFocus()` also turns false when the window is visible but another app
 * has focus, which is the common case for a long agent run.
 *
 * Anything we cannot determine counts as "not in use", so the notification still
 * goes out: a missed "your run finished" is worse than a redundant one.
 */
export function isPageInUse(
  doc: PageActivityDocument | undefined = globalThis.document,
): boolean {
  if (!doc) {
    return false
  }
  try {
    return doc.visibilityState === 'visible' && doc.hasFocus()
  } catch {
    return false
  }
}

export async function requestTaskNotificationPermission() {
  if (!isTaskNotificationSupported()) {
    return 'denied' as NotificationPermission
  }

  if (globalThis.Notification.permission === 'granted') {
    return 'granted' as NotificationPermission
  }
  if (globalThis.Notification.permission === 'denied') {
    return 'denied' as NotificationPermission
  }

  try {
    return await globalThis.Notification.requestPermission()
  } catch {
    return 'denied' as NotificationPermission
  }
}

export function showTaskNotification({ detail, title }: TaskNotificationPayload) {
  if (!isTaskNotificationSupported() || globalThis.Notification.permission !== 'granted') {
    return false
  }

  // The user is already looking at the result; a system toast on top of it is noise.
  if (isPageInUse()) {
    return false
  }

  try {
    new globalThis.Notification(title, {
      body: detail,
      icon: '/webdroid-agent-logo-128.png',
    })
    return true
  } catch {
    return false
  }
}
