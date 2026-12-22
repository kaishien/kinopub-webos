import { makeAutoObservable } from 'mobx'
import { Query } from 'mobx-tanstack-query'
import { UHD_QUALITY, type HistoryEntry, type ItemShort } from '@/services/api/api.types'
import type { Services } from '@/services/services'
import { episodeLabel, formatClock } from '@/shared/lib/format'
import { itemFocusKey } from '@/shared/lib/index-navigation'
import { Scope } from '@/shared/view-model/use-view-model'
import { link } from '@/app/routes'

interface HomeItem extends ItemShort {
  resume?: { videoId: number; time: number; duration: number; season: number; episode: number }
}

export interface HomeShelf {
  key: string
  title: string
  query: Query<HomeItem[]>
  moreLink?: string
  ranked?: boolean
}

export const CONTINUE_SHELF_KEY = 'continue'
const TOP_COUNT = 10
const CONTINUE_COUNT = 36

export class HomeScreenViewModel {
  private readonly scope = new Scope()
  private readonly allShelves: HomeShelf[]
  continueMenu: HomeItem | null = null

  constructor(private readonly services: Services) {
    const { api, queryClient } = services
    const shelf = (
      key: string,
      title: string,
      fn: (signal: AbortSignal) => Promise<HomeItem[]>,
      extra: Partial<HomeShelf> = {},
    ): HomeShelf => ({
      key,
      title,
      query: new Query<HomeItem[]>({
        queryClient,
        abortSignal: this.scope.signal,
        queryKey: key === CONTINUE_SHELF_KEY ? ['home', key, services.auth.user?.username] : ['home', key],
        queryFn: ({ signal }) => fn(signal),
        options: key === CONTINUE_SHELF_KEY ? () => ({ enabled: !services.settings.values.hideContinueRow, staleTime: 0 }) : undefined,
      }),
      ...extra,
    })

    this.allShelves = [
      shelf(CONTINUE_SHELF_KEY, 'Продолжить', async (signal) => this.continueItems((await api.history(1, signal)).history)),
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

  private continueItems(history: HistoryEntry[]): HomeItem[] {
    const latest = new Map<number, { item: ItemShort; resume: NonNullable<HomeItem['resume']>; at: number; completed?: boolean }>()

    // Pick the last episode before removing finished entries, so an older episode cannot reappear.
    for (const { item, media, time, last_seen } of history) {
      const at = last_seen * 1000

      if (!media?.id || (latest.get(item.id)?.at ?? -1) >= at) continue

      latest.set(item.id, {
        item,
        at,
        resume: { videoId: media.id, time, duration: media.duration, season: media.snumber, episode: media.number },
      })
    }

    // The local journal survives power-off between two server updates, including a rewind.
    for (const view of this.services.playbackProgress.recentViews) {
      const previous = latest.get(view.itemId)
      const item = previous?.item ?? view.preview
      const at = view.recordedAt

      if (!item || (previous && previous.at > at)) continue

      latest.set(item.id, {
        item,
        at,
        completed: view.completed,
        resume: {
          videoId: view.videoId,
          time: view.time,
          duration: view.duration ?? 0,
          season: view.season ?? 0,
          episode: view.videoNumber,
        },
      })
    }

    const items: HomeItem[] = []
    const hidden = this.hiddenUntilWatched

    for (const { item, completed, resume, at } of [...latest.values()].sort((a, b) => b.at - a.at)) {
      if (completed || at <= hidden[item.id] || !(resume.time >= 1 && resume.time < resume.duration)) continue

      items.push({ ...item, resume })
      if (items.length === CONTINUE_COUNT) break
    }

    return items
  }

  private get hiddenKey() {
    return `continue-hidden:${this.services.auth.user?.username ?? ''}`
  }

  private get hiddenUntilWatched() {
    return this.services.storage.get<Record<number, number>>(this.hiddenKey, {})
  }

  openContinueMenu(item: HomeItem) {
    this.continueMenu = item
  }

  closeContinueMenu(hide = false) {
    const selected = this.continueMenu

    this.continueMenu = null
    if (!selected) return undefined

    const query = this.allShelves.find((s) => s.key === CONTINUE_SHELF_KEY)!.query
    const items = query.data ?? []
    const index = items.findIndex((card) => card.id === selected.id)

    if (hide && index >= 0) {
      // Only hide this viewing. A later watch on this TV or another device brings it back.
      this.services.storage.set(this.hiddenKey, { ...this.hiddenUntilWatched, [selected.id]: Date.now() })
      query.setData(items.filter((card) => card.id !== selected.id))
    }

    const count = query.data?.length ?? 0

    return count && index >= 0 ? itemFocusKey(`ROW-${CONTINUE_SHELF_KEY}`, Math.min(index, count - 1)) : this.firstShelfFocusKey
  }

  continueSubtitle({ resume }: HomeItem) {
    if (!resume) return undefined

    const time = formatClock(resume.time)

    return resume.season ? `${episodeLabel(resume.season, resume.episode)} · ${time}` : time
  }

  continueProgress({ resume }: HomeItem) {
    return resume && resume.time / resume.duration
  }

  continueWatching({ id, resume }: HomeItem) {
    if (resume) void this.services.router.navigate(link.player(id, resume.videoId, { t: resume.time }))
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
