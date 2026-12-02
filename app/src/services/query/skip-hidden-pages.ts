import { reaction } from 'mobx'
import type { InfiniteQuery } from 'mobx-tanstack-query'
import type { ItemShort } from '@/services/api/api.types'
import type { SettingsService } from '@/services/settings/settings.service'

/** A page without visible cards can't trigger the grid's normal focus-based pagination. */
export function skipHiddenPages<Page>(
  query: InfiniteQuery<Page, Error, number>,
  settings: SettingsService,
  itemsOf: (page: Page) => ItemShort[],
) {
  return reaction(
    () => {
      if (!settings.values.hideAnime || !query.hasNextPage || query.isFetching || query.error) return

      const pages = query.data?.pages
      const page = pages?.[pages.length - 1]

      if (page && itemsOf(page).every((item) => !settings.isItemVisible(item))) return page
    },
    (page) => {
      if (page) void query.fetchNextPage()
    },
    { fireImmediately: true },
  )
}
