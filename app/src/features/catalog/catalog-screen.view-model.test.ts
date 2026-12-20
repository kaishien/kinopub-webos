import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemShort, ItemsPage } from '@/services/api/api.types'
import { fakeServices, type FakeServices } from '@/test/fake-services'
import { CatalogScreenViewModel } from './catalog-screen.view-model'
import { DEFAULT_SORT, QUALITY_OPTIONS, SORT_OPTIONS } from './filters'

const item = (id: number): ItemShort => ({
  id,
  type: 'movie',
  subtype: '',
  title: `Item ${id}`,
  year: 2024,
  posters: { small: '', medium: '', big: '' },
})
const page = (ids: number[], current: number, total: number): ItemsPage => ({
  items: ids.map(item),
  pagination: { current, total, perpage: ids.length, total_items: 0 },
})
const drama = { id: 2, title: 'Драма' }
const animeGenre = { id: 25, title: 'Аниме' }
const animeSeries = { ...item(10), type: 'serial', genres: [drama, animeGenre] }

describe('CatalogScreenViewModel', () => {
  let services: FakeServices

  beforeEach(() => {
    services = fakeServices()
    services.api.genres.mockResolvedValue([{ id: 1, title: 'Боевик' }, drama])
    services.api.countries.mockResolvedValue([{ id: 7, title: 'США' }])
    services.api.items.mockResolvedValue(page([1, 2], 1, 1))
    services.api.fresh.mockResolvedValue(page([10], 1, 1))
  })

  it('starts from the route parameters and the default sort', async () => {
    const vm = new CatalogScreenViewModel(services, 'movie', { genre: 2 }, 'loc-1')

    expect(vm.title).toBe('Фильмы')
    expect(vm.filter).toEqual({ sort: DEFAULT_SORT, genre: 2 })
    await vi.waitFor(() => expect(vm.list.map((i) => i.id)).toEqual([1, 2]))
    expect(services.api.items).toHaveBeenCalledWith(
      { type: 'movie', sort: DEFAULT_SORT, genre: 2, quality: undefined, year: undefined, country: undefined, page: 1 },
      expect.any(AbortSignal),
    )
    expect(services.api.genres).toHaveBeenCalledWith('movie', expect.any(AbortSignal))
    vm.dispose()
  })

  it('offers the filters the section leaves open, with labels for narrowed and open values', async () => {
    const vm = new CatalogScreenViewModel(services, 'movie', {}, 'loc-2')

    await vi.waitFor(() => expect(vm.kinds).toEqual(['sort', 'genre', 'quality', 'year', 'country']))
    expect(vm.options('sort')).toBe(SORT_OPTIONS)
    expect(vm.options('quality')).toBe(QUALITY_OPTIONS)
    expect(vm.options('genre')).toEqual([
      { value: undefined, title: 'Все' },
      { value: 1, title: 'Боевик' },
      { value: 2, title: 'Драма' },
    ])
    expect(vm.options('country')).toEqual([
      { value: undefined, title: 'Все' },
      { value: 7, title: 'США' },
    ])
    expect(vm.options('year')[0]).toEqual({ value: undefined, title: 'Все' })

    expect(vm.titleOf('sort')).toBe('По обновлению')
    expect(vm.titleOf('genre')).toBe('Все жанры')
    expect(vm.titleOf('quality')).toBe('Любое качество')
    expect(vm.titleOf('year')).toBe('Любой год')
    expect(vm.titleOf('country')).toBe('Все страны')
    expect(vm.isNarrowed('sort')).toBe(false)
    expect(vm.activeIndex('genre')).toBe(0)

    vm.select('genre', 2)
    expect(vm.isNarrowed('genre')).toBe(true)
    expect(vm.titleOf('genre')).toBe('Драма')
    expect(vm.activeIndex('genre')).toBe(2)
    vm.select('sort', 'views-')
    expect(vm.titleOf('sort')).toBe('Популярные')
    expect(vm.activeIndex('sort')).toBe(2)
    vm.dispose()
  })

  it('hides anime in series, including mixed genres under other filters', async () => {
    services.api.genres.mockResolvedValue([animeGenre, drama])
    services.api.items.mockResolvedValue({ items: [animeSeries, { ...item(11), type: 'serial', genres: [drama] }] })
    const vm = new CatalogScreenViewModel(services, 'serial', { genre: 25 }, 'loc-serial')

    await vi.waitFor(() => expect(vm.list.map((i) => i.id)).toEqual([11]))
    expect(vm.filter.genre).toBeUndefined()
    expect(vm.options('genre')).toEqual([
      { value: undefined, title: 'Все' },
      { value: 2, title: 'Драма' },
    ])

    vm.select('genre', 2)
    vm.select('year', '2024')
    await vi.waitFor(() => expect(vm.list.map((i) => i.id)).toEqual([11]))
    expect(services.api.items).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'serial', genre: 2, year: '2024' }),
      expect.any(AbortSignal),
    )
    expect(vm.items.hasNextPage).toBe(false)
    vm.dispose()
  })

  it('skips anime-only pages on initial load and loadMore, resuming from the last server page', async () => {
    services.api.items.mockImplementation(async ({ page: current = 1 }) => ({
      ...page([], current, 6),
      items: current === 2 || current === 5 ? [item(current)] : [animeSeries],
    }))
    const vm = new CatalogScreenViewModel(services, 'serial', { genre: 2 }, 'loc-pages')

    await vi.waitFor(() => expect(vm.list.map((i) => i.id)).toEqual([2]))
    vm.loadMore()
    await vi.waitFor(() => expect(vm.list.map((i) => i.id)).toEqual([2, 5]))
    vm.loadMore()
    await vi.waitFor(() => expect(vm.items.hasNextPage).toBe(false))
    expect(vm.list.map((i) => i.id)).toEqual([2, 5])
    expect(services.api.items.mock.calls.map(([params]) => params.page)).toEqual([1, 2, 3, 4, 5, 6])
    vm.dispose()
  })

  it('stops immediately when the server repeats a filtered-out page', async () => {
    const repeated = { ...page([10], 1, 3), items: [animeSeries] }

    services.api.items.mockResolvedValueOnce(repeated).mockResolvedValueOnce(repeated)
    const vm = new CatalogScreenViewModel(services, 'serial', {}, 'loc-stuck')

    await vi.waitFor(() => expect(vm.items.isLoading).toBe(false))
    expect(vm.error).toContain('страниц')
    expect(vm.list).toEqual([])
    expect(services.api.items.mock.calls.map(([params]) => params.page)).toEqual([1, 2])
    vm.dispose()
  })

  it('rejects a repeated non-empty page on loadMore and stops further grid requests', async () => {
    services.api.items.mockResolvedValue(page([1], 1, 3))
    const vm = new CatalogScreenViewModel(services, 'serial', {}, 'loc-repeat')

    await vi.waitFor(() => expect(vm.list).toHaveLength(1))
    vm.loadMore()
    await vi.waitFor(() => expect(vm.items.isFetchingNextPage).toBe(false))
    expect(vm.error).toContain('страниц')
    expect(vm.list.map((i) => i.id)).toEqual([1])
    vm.loadMore()
    expect(services.api.items.mock.calls.map(([params]) => params.page)).toEqual([1, 2])
    vm.dispose()
  })

  it('finishes with an empty result if every series is anime', async () => {
    services.api.items.mockResolvedValue({ items: [animeSeries] })
    const vm = new CatalogScreenViewModel(services, 'serial', {}, 'loc-empty')

    await vi.waitFor(() => expect(vm.items.isSuccess).toBe(true))
    expect(vm.list).toEqual([])
    expect(vm.items.hasNextPage).toBe(false)
    vm.dispose()
  })

  it('keeps anime in its own section, movie filters and fresh series', async () => {
    const animeMovie = { ...item(12), genres: [animeGenre] }

    services.api.genres.mockResolvedValue([animeGenre])
    services.api.items.mockImplementation(async ({ type }) => ({ items: [type === 'movie' ? animeMovie : animeSeries] }))
    services.api.fresh.mockResolvedValue({ items: [animeSeries] })
    const own = new CatalogScreenViewModel(services, 'anime', {}, 'loc-anime')
    const movies = new CatalogScreenViewModel(services, 'movie', { genre: 25 }, 'loc-movie')
    const fresh = new CatalogScreenViewModel(services, 'fresh', {}, 'loc-fresh')

    fresh.setFreshType('serial')
    await vi.waitFor(() => expect([own.list, movies.list, fresh.list]).toEqual([[animeSeries], [animeMovie], [animeSeries]]))
    expect(movies.options('genre')).toContainEqual({ value: 25, title: 'Аниме' })
    own.dispose()
    movies.dispose()
    fresh.dispose()
  })

  it.each([
    ['anime', 25],
    ['cartoons', 23],
  ] as const)('fixes the genre in %s without limiting the item type', async (section, genre) => {
    const vm = new CatalogScreenViewModel(services, section, {}, 'loc-genre')

    await vi.waitFor(() => expect(vm.kinds).toContain('country'))
    expect(vm.kinds).toEqual(['sort', 'quality', 'year', 'country'])
    expect(services.api.genres).not.toHaveBeenCalled()
    expect(services.api.items).toHaveBeenCalledWith(expect.objectContaining({ type: undefined, genre }), expect.any(AbortSignal))
    vm.dispose()
  })

  it('skips the quality filter in the 4K section', async () => {
    const uhd = new CatalogScreenViewModel(services, '4k', {}, 'loc-4k')

    await vi.waitFor(() => expect(uhd.kinds).toContain('genre'))
    expect(uhd.kinds).toEqual(['sort', 'genre', 'year', 'country'])
    expect(services.api.items).toHaveBeenCalledWith(expect.objectContaining({ quality: 4 }), expect.any(AbortSignal))
    uhd.dispose()
  })

  it('refetches with the new parameters when a filter changes and resets sort to the default on clear', async () => {
    const vm = new CatalogScreenViewModel(services, 'serial', {}, 'loc-3')

    await vi.waitFor(() => expect(vm.list).toHaveLength(2))
    vm.openSheet('quality')
    expect(vm.sheet).toBe('quality')
    vm.select('quality', 3)
    expect(vm.sheet).toBeNull()
    await vi.waitFor(() =>
      expect(services.api.items).toHaveBeenCalledWith(expect.objectContaining({ type: 'serial', quality: 3 }), expect.any(AbortSignal)),
    )

    vm.select('sort', undefined)
    expect(vm.filter.sort).toBe(DEFAULT_SORT)
    vm.select('quality', undefined)
    expect(vm.filter.quality).toBeUndefined()
    vm.closeSheet()
    vm.dispose()
  })

  it('remembers filters and the fresh tab per location in focus memory and restores them on remount', async () => {
    const first = new CatalogScreenViewModel(services, 'movie', {}, 'loc-4')

    first.select('year', '2020')
    first.select('country', 7)
    first.dispose()

    expect(services.focusMemory.state('loc-4', 'filter')).toEqual({ sort: DEFAULT_SORT, genre: undefined, year: '2020', country: 7 })

    const again = new CatalogScreenViewModel(services, 'movie', { sort: 'views-' }, 'loc-4')

    expect(again.filter).toEqual({ sort: DEFAULT_SORT, genre: undefined, year: '2020', country: 7 })
    again.dispose()

    const other = new CatalogScreenViewModel(services, 'movie', { sort: 'views-' }, 'loc-other')

    expect(other.filter).toEqual({ sort: 'views-', genre: undefined })
    other.dispose()

    const fresh = new CatalogScreenViewModel(services, 'fresh', {}, 'loc-fresh')

    fresh.setFreshType('serial')
    fresh.dispose()
    expect(new CatalogScreenViewModel(services, 'fresh', {}, 'loc-fresh').freshType).toBe('serial')
  })

  it('uses the fresh endpoint and type tabs for the «Новинки» section with no filters', async () => {
    const vm = new CatalogScreenViewModel(services, 'fresh', {}, 'loc-5')

    expect(vm.title).toBe('Новинки')
    expect(vm.freshType).toBe('movie')
    expect(vm.kinds).toEqual([])
    await vi.waitFor(() => expect(vm.list.map((i) => i.id)).toEqual([10]))
    expect(services.api.fresh).toHaveBeenCalledWith('movie', 1, expect.any(AbortSignal))
    expect(services.api.items).not.toHaveBeenCalled()
    expect(services.api.genres).not.toHaveBeenCalled()
    expect(services.api.countries).not.toHaveBeenCalled()

    services.api.fresh.mockResolvedValue(page([20], 1, 1))
    vm.setFreshType('tvshow')
    await vi.waitFor(() => expect(vm.list.map((i) => i.id)).toEqual([20]))
    expect(services.api.fresh).toHaveBeenLastCalledWith('tvshow', 1, expect.any(AbortSignal))
    vm.dispose()
  })

  it('loads the next page only while one remains and none is in flight', async () => {
    services.api.items.mockImplementation((params: { page?: number }) =>
      Promise.resolve(params.page === 2 ? page([3, 4], 2, 2) : page([1, 2], 1, 2)),
    )
    const vm = new CatalogScreenViewModel(services, 'movie', {}, 'loc-6')

    await vi.waitFor(() => expect(vm.list).toHaveLength(2))
    expect(vm.items.hasNextPage).toBe(true)
    vm.loadMore()
    vm.loadMore()
    await vi.waitFor(() => expect(vm.list.map((i) => i.id)).toEqual([1, 2, 3, 4]))
    expect(services.api.items).toHaveBeenCalledTimes(2)
    expect(vm.items.hasNextPage).toBe(false)
    vm.loadMore()
    expect(services.api.items).toHaveBeenCalledTimes(2)
    vm.dispose()
  })

  it('exposes the list error message', async () => {
    const { ApiError } = await import('@/services/api/api.service')

    services.api.items.mockRejectedValue(new ApiError(500, 'Ошибка каталога'))
    const vm = new CatalogScreenViewModel(services, 'movie', {}, 'loc-7')

    await vi.waitFor(() => expect(vm.error).toBe('Ошибка каталога'))
    expect(vm.list).toEqual([])
    vm.dispose()
  })

  it('falls back to a plain section for an unknown id', () => {
    const vm = new CatalogScreenViewModel(services, 'weird', {}, 'loc-8')

    expect(vm.section).toEqual({ id: 'weird', title: 'weird', type: 'weird' })
    vm.dispose()
  })
})
