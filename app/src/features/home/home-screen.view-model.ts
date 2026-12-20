import { makeAutoObservable } from 'mobx'
import { Query } from 'mobx-tanstack-query'
import { UHD_QUALITY, type ItemShort } from '@/services/api/api.types'
import type { Services } from '@/services/services'
import { Scope } from '@/shared/view-model/use-view-model'
import { link } from '@/app/routes'

export interface HomeShelf {
  key: string
  title: string
  query: Query<ItemShort[]>
  moreLink?: string
  ranked?: boolean
}

export const CONTINUE_SHELF_KEY = 'continue'
const TOP_COUNT = 10

export class HomeScreenViewModel {
  private readonly scope = new Scope()
  private readonly allShelves: HomeShelf[]

  constructor(private readonly services: Services) {
    const { api, queryClient } = services
    const shelf = (
      key: string,
      title: string,
      fn: (signal: AbortSignal) => Promise<ItemShort[]>,
      extra: Partial<HomeShelf> = {},
    ): HomeShelf => ({
      key,
      title,
      query: new Query<ItemShort[]>({
        queryClient,
        abortSignal: this.scope.signal,
        queryKey: ['home', key],
        queryFn: ({ signal }) => fn(signal),
        options: key === CONTINUE_SHELF_KEY ? () => ({ enabled: !services.settings.values.hideContinueRow }) : undefined,
      }),
      ...extra,
    })

    this.allShelves = [
      shelf(CONTINUE_SHELF_KEY, 'Продолжить', (s) => api.watchingSerials(1, s)),
      shelf('fresh-movie', 'Новые фильмы', (s) => api.shelf('fresh', 'movie', s), {
        moreLink: link.catalog('movie', { sort: 'created-' }),
      }),
      // «hot» is what Kinopub ranks by current views: the same data as a Top-10, just numbered.
      shelf('top-movie', 'Топ-10 фильмов', (s) => api.shelf('hot', 'movie', s).then((items) => items.slice(0, TOP_COUNT)), {
        ranked: true,
      }),
      shelf('fresh-serial', 'Новые сериалы', (s) => api.shelf('fresh', 'serial', s), {
        moreLink: link.catalog('serial', { sort: 'created-' }),
      }),
      shelf('top-serial', 'Топ-10 сериалов', (s) => api.shelf('hot', 'serial', s).then((items) => items.slice(0, TOP_COUNT)), {
        ranked: true,
      }),
      shelf('fresh-4k', 'Новое в 4K', (s) => api.items({ quality: UHD_QUALITY, sort: 'created-' }, s).then((page) => page.items), {
        moreLink: link.catalog('4k', { sort: 'created-' }),
      }),
      shelf('popular-tvshow', 'ТВ-шоу', (s) => api.shelf('popular', 'tvshow', s), { moreLink: link.catalog('tvshow', { sort: 'views-' }) }),
      shelf('fresh-docu', 'Документальное', (s) => api.shelf('fresh', 'documovie', s), {
        moreLink: link.catalog('documovie', { sort: 'created-' }),
      }),
    ]
    makeAutoObservable<this, 'scope' | 'services' | 'allShelves'>(
      this,
      { scope: false, services: false, allShelves: false },
      { autoBind: true },
    )
  }

  get shelves(): HomeShelf[] {
    return this.services.settings.values.hideContinueRow ? this.allShelves.filter((s) => s.key !== CONTINUE_SHELF_KEY) : this.allShelves
  }

  get visibleShelves(): HomeShelf[] {
    return this.shelves.filter((s) => (s.query.data?.length ?? 0) > 0)
  }

  get isLoading() {
    return this.visibleShelves.length === 0 && this.shelves.some((s) => s.query.isLoading)
  }

  get error(): string | null {
    if (this.visibleShelves.length > 0 || this.isLoading) return null

    const failed = this.shelves.find((s) => s.query.error)

    return failed ? (failed.query.error as Error).message : null
  }

  get firstShelfFocusKey() {
    const first = this.visibleShelves[0]

    return first ? `ROW-${first.key}` : undefined
  }

  retry() {
    this.shelves.forEach((s) => void s.query.refetch())
  }

  dispose() {
    this.scope.dispose()
  }
}
