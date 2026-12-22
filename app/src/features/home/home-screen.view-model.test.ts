import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/services/api/api.service'
import type { HistoryEntry, HistoryPage, ItemShort } from '@/services/api/api.types'
import { fakeServices, flush, type FakeServices } from '@/test/fake-services'
import { CONTINUE_SHELF_KEY, HomeScreenViewModel } from './home-screen.view-model'

const item = (id: number): ItemShort => ({
  id,
  type: 'movie',
  subtype: '',
  title: `Item ${id}`,
  year: 2024,
  posters: { small: '', medium: '', big: '' },
})
const items = (count: number, from = 1) => Array.from({ length: count }, (_, i) => item(from + i))

function entry(id: number, time = 1503, episode = 0, lastSeen = 100): HistoryEntry {
  return {
    item: { ...item(id), type: episode ? 'serial' : 'movie' },
    media: { id: id * 100 + episode, number: episode || 1, snumber: episode ? 2 : 0, title: '', duration: 3493 },
    time,
    last_seen: lastSeen,
    first_seen: 0,
    counter: 1,
  }
}

function history(...entries: HistoryEntry[]): HistoryPage {
  return { history: entries, pagination: { current: 1, total: 1, perpage: 36, total_items: entries.length } }
}

function homeServices() {
  const services = fakeServices()

  services.api.items.mockResolvedValue({ items: [] })
  services.api.shelf.mockResolvedValue([])

  return services
}

describe('HomeScreenViewModel', () => {
  let services: FakeServices

  beforeEach(() => {
    services = homeServices()
  })

  it('lays the shelves out in the fixed order with their titles and links', () => {
    const vm = new HomeScreenViewModel(services)

    expect(vm.shelves.map((s) => [s.key, s.title])).toEqual([
      [CONTINUE_SHELF_KEY, 'Продолжить'],
      ['fresh-movie', 'Новые фильмы'],
      ['top-movie', 'Топ-10 фильмов'],
      ['fresh-serial', 'Новые сериалы'],
      ['top-serial', 'Топ-10 сериалов'],
      ['fresh-4k', 'Новое в 4K'],
      ['popular-tvshow', 'ТВ-шоу'],
      ['fresh-docu', 'Документальное'],
    ])
    expect(vm.shelves.filter((s) => s.ranked).map((s) => s.key)).toEqual(['top-movie', 'top-serial'])
    expect(vm.shelves.find((s) => s.key === 'fresh-movie')?.moreLink).toBe('/catalog/movie?sort=created-')
    expect(vm.shelves.find((s) => s.key === 'fresh-4k')?.moreLink).toBe('/catalog/4k?sort=created-')
    expect(vm.shelves.find((s) => s.key === 'popular-tvshow')?.moreLink).toBe('/catalog/tvshow?sort=views-')
    expect(vm.shelves.find((s) => s.key === CONTINUE_SHELF_KEY)?.moreLink).toBeUndefined()
    vm.dispose()
  })

  it('requests each shelf from the matching endpoint and trims Top-10 rows to ten', async () => {
    services.api.history.mockResolvedValue(history(entry(1), entry(2)))
    services.api.shelf.mockImplementation((shelf: string) => Promise.resolve(shelf === 'hot' ? items(25) : items(3)))
    services.api.items.mockResolvedValue({ items: items(4, 100) })
    const vm = new HomeScreenViewModel(services)

    await vi.waitFor(() => expect(vm.shelves.every((s) => s.query.isSuccess)).toBe(true))

    expect(services.api.history).toHaveBeenCalledWith(1, expect.any(AbortSignal))
    expect(services.api.shelf.mock.calls.map(([shelf, type]) => `${shelf}/${type}`)).toEqual([
      'fresh/movie',
      'hot/movie',
      'fresh/serial',
      'hot/serial',
      'popular/tvshow',
      'fresh/documovie',
    ])
    expect(services.api.items).toHaveBeenCalledWith({ quality: 4, sort: 'created-' }, expect.any(AbortSignal))

    const byKey = Object.fromEntries(vm.shelves.map((s) => [s.key, s.query.data]))

    expect(byKey['top-movie']).toHaveLength(10)
    expect(byKey['top-serial']).toHaveLength(10)
    expect(byKey['fresh-movie']).toHaveLength(3)
    expect(byKey['fresh-4k']?.map((i) => i.id)).toEqual([100, 101, 102, 103])
    vm.dispose()
  })

  it('continues the latest episode and film in recency order, with time-based progress and direct playback', async () => {
    services.api.history.mockResolvedValue(
      history(
        entry(1, 900, 2, 100),
        entry(2, 90, 0, 120),
        entry(1, 1503, 3, 140),
        entry(3, 3493, 4, 150),
        entry(3, 800, 3, 80),
        entry(4, 0),
        entry(5, 3494),
      ),
    )
    const navigate = vi.spyOn(services.router, 'navigate')
    const vm = new HomeScreenViewModel(services)

    await vi.waitFor(() => expect(vm.shelves[0].query.isSuccess).toBe(true))
    const row = vm.shelves[0].query.data!

    expect(row.map((card) => card.id)).toEqual([1, 2])
    expect(vm.continueSubtitle(row[0])).toBe('S2 E3 · 25:03')
    expect(vm.continueSubtitle(row[1])).toBe('01:30')
    expect(vm.continueProgress(row[0])).toBeCloseTo(1503 / 3493)
    vm.continueWatching(row[0])
    expect(navigate).toHaveBeenLastCalledWith('/item/1/play/103?t=1503')
    vm.continueWatching(row[1])
    expect(navigate).toHaveBeenLastCalledWith('/item/2/play/200?t=90')
    expect(services.api.item).not.toHaveBeenCalled()
    expect(services.api.watchingSerials).not.toHaveBeenCalled()
    vm.dispose()
  })

  it('uses the newer local episode, honors rewinds and skips a finished selection', async () => {
    services.api.history.mockResolvedValue(history(entry(1, 1700, 2), entry(2, 400), entry(3, 400)))
    const progress = services.playbackProgress

    progress.record(1, entry(1, 0, 3).media, 123, 2, false)
    progress.record(2, entry(2).media, 80, undefined, false)
    progress.record(3, entry(3).media, 3400, undefined, false)
    progress.complete(3, 300)
    const vm = new HomeScreenViewModel(services)

    await vi.waitFor(() => expect(vm.shelves[0].query.isSuccess).toBe(true))
    const row = vm.shelves[0].query.data!

    expect(row).toHaveLength(2)
    expect(vm.continueSubtitle(row.find((card) => card.id === 1)!)).toBe('S2 E3 · 02:03')
    expect(vm.continueSubtitle(row.find((card) => card.id === 2)!)).toBe('01:20')
    vm.dispose()
  })

  it('restores a new series after power loss before the first sync and accepts a newer server view', async () => {
    const { item: series, media } = entry(4, 125, 3)

    services.playbackProgress.start(4, media, 0, 2, series)
    services.playbackProgress.record(4, media, 125.8, 2, false)
    services.playbackProgress.dispose()

    const restored = homeServices()

    restored.api.history.mockResolvedValue(history())
    const vm = new HomeScreenViewModel(restored)

    await vi.waitFor(() => expect(vm.shelves[0].query.isSuccess).toBe(true))
    const row = vm.shelves[0].query.data!

    expect(row.map((card) => card.id)).toEqual([4])
    expect(vm.continueSubtitle(row[0])).toBe('S2 E3 · 02:05')
    restored.api.history.mockResolvedValue(history(entry(4, 345, 4, Math.floor(Date.now() / 1000) + 60)))
    await vm.shelves[0].query.refetch()
    expect(vm.continueSubtitle(vm.shelves[0].query.data![0])).toBe('S2 E4 · 05:45')
    vm.dispose()
  })

  it('hides one title across restarts without clearing its history, then restores it after another viewing', async () => {
    const page = history(entry(1, 1503, 3), entry(1, 800, 2, 80), entry(2))

    services.api.history.mockResolvedValue(page)
    services.playbackProgress.record(1, page.history[0].media, 1503, 2, false)
    const vm = new HomeScreenViewModel(services)
    const row = vm.shelves[0].query

    await vi.waitFor(() => expect(row.isSuccess).toBe(true))
    vm.openContinueMenu(row.data![0])
    expect(vm.closeContinueMenu(false)).toBe('ROW-continue-0')
    expect(row.data).toHaveLength(2)
    vm.openContinueMenu(row.data![0])
    expect(vm.closeContinueMenu(true)).toBe('ROW-continue-0')
    expect(row.data?.map((card) => card.id)).toEqual([2])
    expect(services.api.clearHistory).not.toHaveBeenCalled()
    expect(services.playbackProgress.lastPlayed(1)?.time).toBe(1503)
    vm.dispose()

    const after = homeServices()

    after.api.history.mockResolvedValue(page)
    const home = new HomeScreenViewModel(after)
    const next = home.shelves[0].query

    await vi.waitFor(() => expect(next.isSuccess).toBe(true))
    expect(next.data?.map((card) => card.id)).toEqual([2])
    after.playbackProgress.record(1, page.history[0].media, 1620, 2, false)
    await next.refetch()
    expect(next.data?.map((card) => card.id)).toEqual([1, 2])
    expect(home.continueSubtitle(next.data![0])).toBe('S2 E3 · 27:00')
    home.dispose()
  })

  it('returns focus to the previous card and then the next shelf when removing the last card', async () => {
    services.api.history.mockResolvedValue(history(entry(1), entry(2)))
    services.api.shelf.mockResolvedValue(items(1))
    services.api.items.mockResolvedValue({ items: [] })
    const vm = new HomeScreenViewModel(services)
    const row = vm.shelves[0].query

    await vi.waitFor(() => expect(vm.shelves.every((s) => s.query.isSuccess)).toBe(true))
    vm.openContinueMenu(row.data![1])
    expect(vm.closeContinueMenu(true)).toBe('ROW-continue-0')
    vm.openContinueMenu(row.data![0])
    expect(vm.closeContinueMenu(true)).toBe('ROW-fresh-movie')
    expect(vm.firstShelfFocusKey).toBe('ROW-fresh-movie')
    vm.dispose()
  })

  it('hides empty shelves and the continue row when the setting asks for it', async () => {
    services.api.history.mockResolvedValue(history(entry(1)))
    services.api.shelf.mockImplementation((_shelf: string, type: string) => Promise.resolve(type === 'movie' ? items(2) : []))
    services.api.items.mockResolvedValue({ items: [] })
    const vm = new HomeScreenViewModel(services)

    await vi.waitFor(() => expect(vm.shelves.every((s) => s.query.isSuccess)).toBe(true))
    expect(vm.visibleShelves.map((s) => s.key)).toEqual([CONTINUE_SHELF_KEY, 'fresh-movie', 'top-movie'])
    expect(vm.firstShelfFocusKey).toBe(`ROW-${CONTINUE_SHELF_KEY}`)

    services.settings.set('hideContinueRow', true)
    expect(vm.visibleShelves.map((s) => s.key)).toEqual(['fresh-movie', 'top-movie'])
    expect(vm.firstShelfFocusKey).toBe('ROW-fresh-movie')
    vm.dispose()
  })

  it('skips the hidden continue request on load and retry, then fetches when shown', async () => {
    services.settings.set('hideContinueRow', true)
    services.api.history.mockResolvedValue(history(entry(1)))
    services.api.shelf.mockResolvedValue([])
    services.api.items.mockResolvedValue({ items: [] })
    const vm = new HomeScreenViewModel(services)

    await vi.waitFor(() => expect(vm.isLoading).toBe(false))
    vm.retry()
    await flush()
    expect(services.api.history).not.toHaveBeenCalled()

    services.settings.set('hideContinueRow', false)
    await vi.waitFor(() => expect(vm.firstShelfFocusKey).toBe('ROW-continue'))
    expect(services.api.history).toHaveBeenCalledOnce()
    vm.dispose()
  })

  it('is loading until the first shelf arrives and has no focus key while empty', async () => {
    let resolveContinue!: (value: HistoryPage) => void

    services.api.history.mockReturnValue(new Promise((resolve) => (resolveContinue = resolve)))
    services.api.shelf.mockReturnValue(new Promise(() => {}))
    services.api.items.mockReturnValue(new Promise(() => {}))
    const vm = new HomeScreenViewModel(services)

    await flush()
    expect(vm.isLoading).toBe(true)
    expect(vm.error).toBeNull()
    expect(vm.firstShelfFocusKey).toBeUndefined()

    resolveContinue(history(entry(1)))
    await vi.waitFor(() => expect(vm.isLoading).toBe(false))
    expect(vm.visibleShelves.map((s) => s.key)).toEqual([CONTINUE_SHELF_KEY])
    vm.dispose()
  })

  it('surfaces the first failed shelf error only when nothing is visible, and retry refetches every shelf', async () => {
    services.api.history.mockRejectedValue(new ApiError(500, 'Сервер недоступен'))
    services.api.shelf.mockResolvedValue([])
    services.api.items.mockResolvedValue({ items: [] })
    const vm = new HomeScreenViewModel(services)

    await vi.waitFor(() => expect(vm.error).toBe('Сервер недоступен'))
    expect(vm.isLoading).toBe(false)

    services.api.history.mockResolvedValue(history(entry(1)))
    const callsBefore = services.api.shelf.mock.calls.length

    vm.retry()
    await vi.waitFor(() => expect(vm.visibleShelves.map((s) => s.key)).toEqual([CONTINUE_SHELF_KEY]))
    expect(vm.error).toBeNull()
    expect(services.api.shelf.mock.calls.length).toBe(callsBefore + 6)
    vm.dispose()
  })

  it('keeps the error hidden while any shelf has content', async () => {
    services.api.history.mockRejectedValue(new ApiError(500, 'boom'))
    services.api.shelf.mockResolvedValue(items(1))
    services.api.items.mockResolvedValue({ items: [] })
    const vm = new HomeScreenViewModel(services)

    await vi.waitFor(() => expect(vm.shelves[0].query.error).toBeTruthy())
    await vi.waitFor(() => expect(vm.visibleShelves.length).toBeGreaterThan(0))
    expect(vm.error).toBeNull()
    vm.dispose()
  })
})
