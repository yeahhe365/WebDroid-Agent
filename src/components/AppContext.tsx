/* eslint-disable react-refresh/only-export-components -- context+hooks colocated; hooks are stable, HMR hint not worth a file split */
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createChatDrafts } from '../lib/chatComposer'
import type { AppCopy, Locale } from '../lib/appCopy'

export type AppContextValue = {
  copy: AppCopy
  locale: Locale
  chatDrafts?: ReturnType<typeof createChatDrafts>
}

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({
  value,
  children,
}: {
  value: AppContextValue
  children: ReactNode
}) {
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useAppCopy(): AppCopy {
  const context = useContext(AppContext)
  if (!context) {
    throw new Error('useAppCopy must be used within an AppProvider')
  }
  return context.copy
}

export function useAppLocale(fallback?: Locale): Locale {
  const context = useContext(AppContext)
  if (!context && fallback) return fallback
  if (!context) {
    throw new Error('useAppLocale must be used within an AppProvider')
  }
  return context.locale
}

export function useChatDraft(threadId: string) {
  const context = useContext(AppContext)
  const [drafts] = useState(() => context?.chatDrafts ?? createChatDrafts())
  const value = useSyncExternalStore(drafts.subscribe, () => drafts.get(threadId), () => '')
  const update = (next: string | ((draft: string) => string)) => {
    drafts.set(threadId, typeof next === 'function' ? next(drafts.get(threadId)) : next)
  }
  return [value, update] as const
}
