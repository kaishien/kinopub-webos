import { ApiError } from '@/services/api/api.service'
import type { ItemsPage } from '@/services/api/api.types'
import { nextPage } from '@/services/query/next-page'

export class PaginationError extends ApiError {
  constructor(expected: number, actual: number) {
    // The request succeeded, but retrying this response would repeat the same page.
    super(200, `Сервер вернул страницу ${actual} вместо ${expected}`)
  }
}

/** The grid requests more on focus, so skip empty pages until there is a card to focus or the catalog ends. */
export async function loadFilteredPage(page: number, excludeGenre: number, fetchPage: (page: number) => Promise<ItemsPage>) {
  for (;;) {
    const result = await fetchPage(page)

    if (result.pagination && result.pagination.current !== page) throw new PaginationError(page, result.pagination.current)

    const items = result.items.filter((item) => !item.genres?.some((g) => g.id === excludeGenre))
    const next = nextPage(result)

    if (items.length || next === null) return { ...result, items }

    page = next
  }
}
