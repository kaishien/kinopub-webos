import { Query } from 'mobx-tanstack-query'
import type { Collection, ItemShort } from '@/services/api/api.types'
import type { Services } from '@/services/services'
import { Scope } from '@/shared/view-model/use-view-model'

export class CollectionScreenViewModel {
  private readonly scope = new Scope()
  readonly data: Query<{ items: ItemShort[]; collection: Collection }>

  constructor(
    private readonly services: Services,
    readonly id: number,
  ) {
    const { api, queryClient } = services

    this.data = new Query<{ items: ItemShort[]; collection: Collection }>({
      queryClient,
      abortSignal: this.scope.signal,
      queryKey: ['collections', id],
      queryFn: ({ signal }) => api.collectionItems(id, signal),
    })
  }

  get list(): ItemShort[] {
    return this.services.settings.visibleItems(this.data.data?.items ?? [])
  }

  dispose() {
    this.scope.dispose()
  }
}
