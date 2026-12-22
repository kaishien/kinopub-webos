import { comparer, observable, reaction } from 'mobx'
import type { QualityPreference } from '@/services/settings/settings.service'
import type { TrackMemoryService } from '@/services/track-memory/track-memory.service'
import { HlsStream } from '@/shared/lib/hls-stream/hls-stream'
import type { PlaylistRequest } from '@/shared/lib/hls-stream/playlist-loader'

const PRELOAD_DELAY_MS = 700

interface Target {
  itemId: number
  videoId: number
  url?: string
  position: number
  quality: QualityPreference
}

/** The current screen owns one detached stream until the next player takes it. */
export class VideoPreload {
  private pending?: { target: Target; stream: HlsStream }

  constructor(
    private readonly request: PlaylistRequest,
    private readonly memory: TrackMemoryService,
  ) {}

  watch(getTarget: () => Target | null, delayMs = PRELOAD_DELAY_MS) {
    let timer: ReturnType<typeof setTimeout>
    const cancel = () => {
      clearTimeout(timer)
      // React attaches the player's video ref before disposing the previous screen's effects.
      if (this.pending && !this.pending.stream.attached) this.pending.stream.dispose()

      this.pending = undefined
    }

    const visible = observable.box(!document.hidden)
    const onVisibility = () => visible.set(!document.hidden)

    document.addEventListener('visibilitychange', onVisibility)
    const stop = reaction(
      () => (visible.get() ? getTarget() : null),
      (target) => {
        cancel()
        const url = target?.url

        if (!target || !url) return

        timer = setTimeout(() => {
          const stream = this.create(target)

          this.pending = { target, stream }
          stream.load(url, target.position, true)
        }, delayMs)
      },
      { fireImmediately: true, equals: comparer.shallow },
    )

    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
      cancel()
    }
  }

  open(target: Target) {
    const pending = this.pending

    // A render can be retried. Ownership changes only when the video is attached.
    if (pending && !pending.stream.failure && comparer.shallow(pending.target, target)) return pending.stream

    return this.create(target)
  }

  private create({ itemId, quality }: Target) {
    return new HlsStream(quality, this.request, () => this.memory.get(itemId).audio)
  }
}
