import type { ApiService } from '@/services/api/api.service'
import type { Video } from '@/services/api/api.types'
import type { PlaybackProgressService } from '@/services/playback-progress/playback-progress.service'
import type { AppQueryClient } from '@/services/query/query-client'
import { itemQueryKey } from '@/services/query/item-query-key'

const MARK_INTERVAL_MS = 15000

interface WatchProgressOptions {
  itemId: number
  isTrailer: boolean
  video: () => Video | undefined
  season: () => number
  time: () => number | undefined
  api: Pick<ApiService, 'toggleWatched'>
  progress: Pick<PlaybackProgressService, 'record' | 'complete'>
  queryClient: Pick<AppQueryClient, 'invalidateQueries'>
}

export class WatchProgress {
  private lastMarkAt = 0
  private lastSecond = -1
  private markedWatched = false

  constructor(private readonly options: WatchProgressOptions) {}

  markTime(force: boolean) {
    const { video, time, isTrailer, itemId, season, progress } = this.options
    const current = video()
    const at = time()

    if (!current || at === undefined || isTrailer) return

    const now = Date.now()
    const sync = force || now - this.lastMarkAt >= MARK_INTERVAL_MS
    const second = Math.floor(at)

    // Keep subsecond precision on pause/exit, but avoid rewriting the journal on every timeupdate.
    if (!sync && second === this.lastSecond) return

    this.lastSecond = second
    if (sync) this.lastMarkAt = now

    progress.record(itemId, current, at, season() || undefined, sync)
  }

  markWatched() {
    const { video, isTrailer, itemId, season, api, progress } = this.options
    const current = video()

    if (!current || isTrailer) return

    progress.complete(itemId, current.id)
    if (this.markedWatched || current.watching.status === 1) return

    this.markedWatched = true
    void api.toggleWatched(itemId, current.number, season() || undefined).catch(() => {})
  }

  dispose() {
    void this.options.queryClient.invalidateQueries({ queryKey: ['home', 'continue'] })
    void this.options.queryClient.invalidateQueries({ queryKey: itemQueryKey(this.options.itemId) })
  }
}
