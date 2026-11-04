import { reaction } from 'mobx'
import type { ApiService } from '@/services/api/api.service'
import type { UiService } from '@/services/ui/ui.service'
import { ITEM_STALE_MS, itemQueryKey } from './item-query-key'
import type { AppQueryClient } from './query-client'

const FOCUS_DWELL_MS = 400

export class ItemPrefetch {
  private timer: ReturnType<typeof setTimeout> | undefined
  private readyId: number | null = null
  private active = false
  private disposed = false
  private readonly stop: () => void

  constructor(
    private readonly api: Pick<ApiService, 'item'>,
    private readonly queryClient: AppQueryClient,
    ui: Pick<UiService, 'focused'>,
  ) {
    this.stop = reaction(
      () => ui.focused?.item.id ?? null,
      (id) => {
        clearTimeout(this.timer)
        this.readyId = null
        if (id === null) return

        this.timer = setTimeout(() => {
          this.readyId = id
          this.prefetch()
        }, FOCUS_DWELL_MS)
      },
      { fireImmediately: true },
    )
  }

  dispose() {
    this.disposed = true
    this.stop()
    clearTimeout(this.timer)
    this.readyId = null
  }

  private prefetch() {
    if (this.disposed || this.active || this.readyId === null) return

    const id = this.readyId

    this.readyId = null
    this.active = true
    void this.queryClient
      .prefetchQuery({
        queryKey: itemQueryKey(id),
        queryFn: ({ signal }) => this.api.item(id, signal),
        staleTime: ITEM_STALE_MS,
        retry: false,
      })
      .finally(() => {
        this.active = false
        this.prefetch()
      })
  }
}
