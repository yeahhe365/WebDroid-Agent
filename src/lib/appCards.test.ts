import { describe, expect, it, vi } from 'vitest'
import {
  APP_CARDS_KEY,
  commitAppCards,
  createDefaultAppCards,
  loadAppCards,
  parseAppCardsJson,
  resolveAppCard,
  saveAppCards,
  serializeAppCards,
} from './appCards'

function memoryStorage(initial: Record<string, string> = {}) {
  const values = { ...initial }
  return {
    getItem: vi.fn((key: string) => values[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values[key] = value
    }),
  }
}

describe('app cards', () => {
  it('loads built-in cards by default', () => {
    const appCards = loadAppCards(memoryStorage())

    expect(resolveAppCard(appCards, 'com.android.chrome')).toContain('address bar')
  })

  it('loads distinct guidance for Chinese apps only by exact foreground package', () => {
    const cards = createDefaultAppCards()
    expect(Object.keys(cards)).toHaveLength(32)
    expect(parseAppCardsJson(serializeAppCards(cards))).toEqual(cards)
    expect(resolveAppCard(cards, 'com.tencent.mm')).toContain('聊天记录')
    expect(resolveAppCard(cards, 'com.tencent.mm.other')).toBeUndefined()
    expect(resolveAppCard(cards, 'com.MobileTicket')).toContain('候补')
    expect(resolveAppCard(cards, 'com.jingdong.app.mall')).toContain('以旧换新')
  })

  it('upgrades the old default set in memory only and honors an explicit new selection', () => {
    const old = createDefaultAppCards()
    for (const id of Object.keys(old)) {
      if (!['com.android.chrome', 'com.google.android.gm', 'com.android.settings'].includes(id)) delete old[id]
    }
    const storage = memoryStorage({ 'webdroid-agent-app-cards': serializeAppCards(old) })
    expect(loadAppCards(storage)).toEqual(createDefaultAppCards())
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(saveAppCards(old, storage)).toBe(true)
    expect(loadAppCards(storage)).toEqual(old)
    old['com.android.chrome'].content = 'My own hint'
    expect(loadAppCards(memoryStorage({ 'webdroid-agent-app-cards': serializeAppCards(old) }))).toEqual(old)
  })

  it('leaves empty and custom-only legacy libraries as they are', () => {
    expect(loadAppCards(memoryStorage({ 'webdroid-agent-app-cards': '{}' }))).toEqual({})
    const json = '{"my.app":"Tip"}'
    expect(loadAppCards(memoryStorage({ 'webdroid-agent-app-cards': json }))).toEqual(parseAppCardsJson(json))
  })

  it('falls back to built-ins when the browser blocks reads', () => {
    const storage = memoryStorage()
    storage.getItem.mockImplementation(() => { throw new Error('Storage blocked') })
    expect(loadAppCards(storage)).toEqual(createDefaultAppCards())
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('persists an intentionally empty map and rejects invalid drafts', () => {
    const storage = memoryStorage()
    saveAppCards(parseAppCardsJson('{}'), storage)
    expect(loadAppCards(storage)).toEqual({})
    expect(() => parseAppCardsJson('[]')).toThrow(TypeError)
    expect(() => parseAppCardsJson('{"com.android.chrome":""}')).toThrow(TypeError)
    expect(() => parseAppCardsJson('{"valid.app":"Ok", "bad":"Invalid"}')).toThrow(TypeError)
  })

  it('parses and saves editable cards', () => {
    const appCards = parseAppCardsJson(
      JSON.stringify({
        'com.example.app': {
          title: 'Example',
          content: '# Example\n- Tap Search first.',
        },
      }),
    )
    const storage = memoryStorage()

    saveAppCards(appCards, storage)

    expect(resolveAppCard(appCards, 'com.example.app')).toContain('Tap Search')
    expect(storage.setItem).toHaveBeenCalledWith(
      'webdroid-agent-app-cards',
      expect.stringContaining('com.example.app'),
    )
  })

  it('reports a refused write instead of throwing from a mount effect', () => {
    // A full quota used to throw here, and because this runs on mount the root error
    // boundary turned it into "something went wrong while starting the app" on every
    // load — with advice to reload, which could never help.
    const storage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }

    expect(() => saveAppCards(createDefaultAppCards(), storage)).not.toThrow()
    expect(saveAppCards(createDefaultAppCards(), storage)).toBe(false)
  })

  it('merges independent edits and refuses stale updates or removal of the same package', () => {
    const storage = memoryStorage({ [APP_CARDS_KEY]: '{"my.app":"Old"}' })
    const base = loadAppCards(storage)
    const first = parseAppCardsJson('{"my.app":"Updated","first.app":"A"}')
    const second = parseAppCardsJson('{"my.app":"Old","second.app":"B"}')
    expect(commitAppCards(base, first, storage)?.changed).toBe(false)
    expect(commitAppCards(base, second, storage)?.changed).toBe(false)
    const both = { ...second, ...first }
    expect(loadAppCards(storage)).toEqual(both)
    expect(commitAppCards(base, {}, storage)).toEqual({ cards: both, changed: true })
    expect(commitAppCards(base, parseAppCardsJson('{"my.app":"Stale"}'), storage)?.changed).toBe(true)
    expect(storage.setItem).toHaveBeenCalledTimes(2)
  })

  it('never overwrites an unreadable or partially recoverable card library', () => {
    const storage = memoryStorage({ [APP_CARDS_KEY]: '{"my.app":"Ok","bad":{}}' })
    expect(commitAppCards(loadAppCards(storage), {}, storage)).toBeNull()
    storage.getItem.mockImplementation(() => { throw new Error('read failed') })
    expect(commitAppCards(loadAppCards(storage), {}, storage)).toBeNull()
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('clones default cards instead of sharing mutable objects', () => {
    const first = createDefaultAppCards()
    const second = createDefaultAppCards()

    first['com.android.chrome'].content = 'changed'

    expect(second['com.android.chrome'].content).toContain('address bar')
  })
})
