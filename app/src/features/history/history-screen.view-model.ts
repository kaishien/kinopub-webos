import { makeAutoObservable } from 'mobx'
import { InfiniteQuery } from 'mobx-tanstack-query'
import type { HistoryEntry, HistoryPage, ItemShort } from '@/services/api/api.types'
import type { Services } from '@/services/services'
import { episodeLabel, formatClock } from '@/shared/lib/format'
import { Scope } from '@/shared/view-model/use-view-model'
import { nextPage } from '@/services/query/next-page'
import { skipHiddenPages } from '@/services/query/skip-hidden-pages'

export class HistoryScreenViewModel {
  private readonly scope = new Scope()
  readonly pages: InfiniteQuery<HistoryPage, Error, number>

  constructor(private readonly services: Services) {
    const { api, queryClient } = services

    this.pages = new InfiniteQuery<HistoryPage, Error, number>({
      queryClient,
      abortSignal: this.scope.signal,
      queryKey: ['history'],
      queryFn: ({ signal, pageParam }) => api.history(pageParam, signal),
      initialPageParam: 1,
      getNextPageParam: nextPage,
      staleTime: 0,
    })
    this.scope.defer(skipHiddenPages(this.pages, services.settings, (page) => page.history.map((entry) => entry.item)))
    makeAutoObservable<this, 'scope' | 'services'>(this, { scope: false, services: false, pages: false }, { autoBind: true })
  }

  get entries(): HistoryEntry[] {
    return this.pages.data?.pages.flatMap((p) => p.history) ?? []
  }

  get items(): ItemShort[] {
    return this.services.settings.visibleItems(this.entries.map((entry) => entry.item))
  }

  private get entryById(): Map<number, HistoryEntry> {
    return new Map(this.entries.map((e) => [e.item.id, e]))
  }

  subtitle(item: ItemShort): string | undefined {
    const entry = this.entryById.get(item.id)

    if (!entry) return undefined

    const media = entry.media

    if (media?.snumber) return `${episodeLabel(media.snumber, media.number)} · ${formatClock(entry.time)}`

    return formatClock(entry.time)
  }

  loadMore() {
    if (this.pages.hasNextPage && !this.pages.isFetchingNextPage) void this.pages.fetchNextPage()
  }

  dispose() {
    this.scope.dispose()
  }
}
