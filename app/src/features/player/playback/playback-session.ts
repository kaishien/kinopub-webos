import { makeAutoObservable, reaction, runInAction } from 'mobx'
import type { StreamKind, VideoFile, VideoQuality } from '@/services/api/api.types'
import type { QualityPreference } from '@/services/settings/settings.service'
import { type HlsStream, QUALITY_ORDER, sortedVideoFiles, type StreamFailure } from '@/shared/lib/hls-stream/hls-stream'
import { Scope } from '@/shared/view-model/use-view-model'
import { StallWatchdog, type StallKind } from '../watchdog/stall-watchdog'

export interface PlaybackSessionOptions {
  startTime: number
  stream: HlsStream
  trailerUrl?: string
  files: () => VideoFile[]
  streamKind: () => StreamKind
  refresh: () => Promise<unknown>
  notify: (message: string) => void
  onTime: (time: number, duration: number, previewing: boolean) => void
  onPlay: () => void
  onPause: () => void
  onLoaded: () => void
  onEnded: () => void
}

const SEEK_COMMIT_MS = 180
const START_FRAME_S = 0.5
const RECOVERY_PROGRESS_S = 10

function isBuffered(ranges: TimeRanges, target: number) {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= target && target < ranges.end(i)) return true
  }

  return false
}

const FAILED_MESSAGE =
  'Видео не воспроизводится: не помогли ни смена качества, ни обновление ссылок, ни запасной способ. Проверьте интернет и попробуйте ещё раз.'

export class PlaybackSession {
  private readonly scope = new Scope()
  readonly stream: HlsStream
  playing = false
  buffering = true
  bufferedToEnd = false
  time: number
  duration = 0
  error = ''
  seekPreview: number | null = null
  fallback = false

  private element: HTMLVideoElement | null = null
  private resumeAt: number | null = null
  private seekTimer: number | null = null
  private lastSeek: { target: number; at: number } | null = null
  private wantsToPlay = true
  private suspended = false
  private refreshing = false
  private refreshedAt: number | null = null
  private autoStepRequested = false
  /** Survives the element's currentTime resetting during a source restart. */
  private position: number
  private readonly watchdog: StallWatchdog

  constructor(private readonly options: PlaybackSessionOptions) {
    this.time = options.startTime
    this.position = options.startTime
    this.resumeAt = options.startTime > 0 ? options.startTime : null
    this.stream = options.stream
    makeAutoObservable<
      this,
      'options' | 'scope' | 'element' | 'resumeAt' | 'seekTimer' | 'lastSeek' | 'wantsToPlay' | 'refreshedAt' | 'position' | 'watchdog'
    >(
      this,
      {
        options: false,
        scope: false,
        stream: false,
        element: false,
        resumeAt: false,
        seekTimer: false,
        lastSeek: false,
        wantsToPlay: false,
        refreshedAt: false,
        position: false,
        watchdog: false,
      },
      { autoBind: true },
    )
    this.watchdog = new StallWatchdog({
      element: () => this.element,
      active: () => !this.suspended && !this.refreshing && this.wantsToPlay && !this.error && this.seekPreview === null,
      onStall: (kind) => this.recover(kind),
    })
    this.scope.defer(() => this.watchdog.dispose())
    this.scope.defer(
      reaction(
        () => (this.usesManifest && !this.suspended && !this.refreshing ? this.bestFile?.url.hls4 : undefined),
        (url) => {
          if (!url) return

          // Signed links can refresh before metadata arrives or while playback is already running.
          this.stream.load(url, this.resumeAt ?? this.position)
          this.resumeAt = null
        },
        { fireImmediately: true },
      ),
    )
    this.scope.defer(
      reaction(
        () => this.stream.failure,
        (failure) => {
          if (failure) this.recover(failure)
        },
      ),
    )
    this.scope.defer(this.stream.dispose)
  }

  get currentTime() {
    const el = this.element

    // webOS may report the first frame (~0.05s) while restoring a source, even on pause/exit.
    // A real rewind updates position in commitSeek before any media events arrive.
    if (!el || (el.currentTime <= START_FRAME_S && this.position > START_FRAME_S)) return undefined

    return el.currentTime
  }

  get isTrailer() {
    return !!this.options.trailerUrl
  }

  get usesManifest() {
    return !this.isTrailer && !this.fallback && this.options.streamKind() === 'hls4'
  }

  get files(): VideoFile[] {
    return sortedVideoFiles(this.options.files())
  }

  get bestFile(): VideoFile | undefined {
    return this.files[0]
  }

  get directFile(): VideoFile | undefined {
    const files = this.files

    if (!files.length) return undefined

    const preference = this.stream.quality

    if (preference === 'max' || preference === 'auto') return files[0]

    const wanted = QUALITY_ORDER.indexOf(preference)

    return files.find((f) => QUALITY_ORDER.indexOf(f.quality as VideoQuality) >= wanted) ?? files[files.length - 1]
  }

  get src(): string | undefined {
    if (this.options.trailerUrl) return this.options.trailerUrl
    if (this.usesManifest) return undefined

    const file = this.directFile

    if (!file) return ''
    if (this.fallback) return file.url.http || file.url.hls

    const kind = this.options.streamKind()

    return file.url[kind] || file.url.hls4 || file.url.http
  }

  get hasSource() {
    return this.usesManifest ? !!this.bestFile : !!this.src
  }

  get currentQuality(): VideoQuality | undefined {
    return this.usesManifest ? this.stream.variant?.quality : (this.directFile?.quality as VideoQuality | undefined)
  }

  get qualities(): VideoQuality[] {
    return this.usesManifest ? this.stream.qualities : this.files.map((f) => f.quality as VideoQuality)
  }

  get hasQualityChoice() {
    return this.qualities.length > 1
  }

  get shownTime() {
    return this.seekPreview ?? this.time
  }

  get progress() {
    return this.duration ? Math.min(100, (this.shownTime / this.duration) * 100) : 0
  }

  get remaining() {
    return Math.max(0, this.duration - this.shownTime)
  }

  attach(element: HTMLVideoElement | null) {
    if (this.element === element) return
    if (this.element) this.unbind(this.element)

    this.element = element
    if (element) this.bind(element)
    if (this.usesManifest) this.stream.attach(element)
  }

  private bind(el: HTMLVideoElement) {
    document.addEventListener('visibilitychange', this.onVisibility)
    el.addEventListener('progress', this.updateBuffer)
    el.addEventListener('timeupdate', this.onTimeUpdate)
    el.addEventListener('durationchange', this.onDurationChange)
    el.addEventListener('play', this.onPlay)
    el.addEventListener('pause', this.onPause)
    el.addEventListener('waiting', this.onWaiting)
    el.addEventListener('playing', this.onPlaying)
    el.addEventListener('ended', this.onEnded)
    el.addEventListener('error', this.onError)
    el.addEventListener('loadedmetadata', this.onLoaded)
    el.addEventListener('seeking', this.onSeeking)
  }

  private unbind(el: HTMLVideoElement) {
    document.removeEventListener('visibilitychange', this.onVisibility)
    el.removeEventListener('progress', this.updateBuffer)
    el.removeEventListener('timeupdate', this.onTimeUpdate)
    el.removeEventListener('durationchange', this.onDurationChange)
    el.removeEventListener('play', this.onPlay)
    el.removeEventListener('pause', this.onPause)
    el.removeEventListener('waiting', this.onWaiting)
    el.removeEventListener('playing', this.onPlaying)
    el.removeEventListener('ended', this.onEnded)
    el.removeEventListener('error', this.onError)
    el.removeEventListener('loadedmetadata', this.onLoaded)
    el.removeEventListener('seeking', this.onSeeking)
  }

  private onVisibility() {
    const el = this.element

    if (!el || this.suspended === document.hidden) return

    this.suspended = document.hidden
    this.watchdog.reset()
    if (this.error || el.ended) return

    if (this.suspended) {
      // Keep user intent separate from the pause imposed by webOS.
      this.position = this.currentTime ?? this.position
      el.pause()
      if (this.usesManifest) this.stream.suspend()

      return
    }

    this.refreshedAt = null
    this.autoStepRequested = false
    if (this.refreshing) return

    const interrupted = el.error || (this.usesManifest && this.stream.failure) || !isBuffered(el.buffered, this.position)

    if (!this.isTrailer && interrupted) {
      void this.refreshLinks(this.position)

      return
    }

    if (this.usesManifest) this.stream.resume(this.position)
    if (this.wantsToPlay) void el.play().catch(() => {})
  }

  private updateBuffer() {
    const el = this.element

    if (!el) return

    const ranges = el.buffered
    const last = ranges.length - 1

    // Audio and video can end a few frames apart. A gap before the last range still needs bandwidth.
    this.bufferedToEnd = last >= 0 && ranges.start(last) <= el.currentTime && ranges.end(last) >= el.duration - 0.1
  }

  private onTimeUpdate() {
    const el = this.element

    const time = this.currentTime

    if (!el || this.suspended || time === undefined) return

    this.time = this.position = time
    if (this.refreshedAt !== null && time >= this.refreshedAt + RECOVERY_PROGRESS_S) this.refreshedAt = null

    this.updateBuffer()
    this.options.onTime(time, this.duration || el.duration || 0, this.seekPreview !== null)
  }

  private onSeeking() {
    this.updateBuffer()
    this.position = this.currentTime ?? this.position
  }

  private onDurationChange() {
    if (this.element?.duration) this.duration = this.element.duration
  }

  private onPlay() {
    this.playing = true
    this.buffering = false
    this.options.onPlay()
  }

  private onPause() {
    this.playing = false
    this.options.onPause()
  }

  private onWaiting() {
    this.buffering = true
  }

  private onPlaying() {
    this.buffering = false
    this.autoStepRequested = false
  }

  private onError() {
    if (this.usesManifest) return // hls.js errors arrive via stream.failure
    // MEDIA_ERR_ABORTED (src change, load()) is not a real failure.
    if (this.element?.error?.code === MediaError.MEDIA_ERR_ABORTED) return

    this.recover('network')
  }

  private onLoaded() {
    const el = this.element

    if (!el) return
    if (this.resumeAt !== null && this.resumeAt > 0) {
      el.currentTime = this.resumeAt
      this.resumeAt = null
    }

    this.options.onLoaded()
    if (this.wantsToPlay && !this.suspended) void el.play().catch(() => {})
    else this.buffering = false
  }

  private onEnded() {
    this.options.onEnded()
  }

  togglePlay(): 'play' | 'pause' | null {
    const el = this.element

    if (!el) return null
    if (el.paused) void el.play().catch(() => {})
    else el.pause()

    this.wantsToPlay = !el.paused

    return el.paused ? 'pause' : 'play'
  }

  pause() {
    this.wantsToPlay = false
    this.element?.pause()
  }

  seekToFraction(fraction: number): boolean {
    const el = this.element

    if (!el || !el.duration) return false

    this.lastSeek = null
    this.seekPreview = Math.max(0, Math.min(1, fraction)) * el.duration
    this.commitSeek()

    return true
  }

  seekBy(delta: number, repeating: boolean): boolean {
    const el = this.element

    if (!el) return false

    const now = performance.now()
    // Consecutive taps add to the last target, even if a buffered seek has already resumed playing.
    const recent = this.lastSeek && (repeating || now - this.lastSeek.at < SEEK_COMMIT_MS) ? this.lastSeek.target : null
    const base = this.seekPreview ?? recent ?? el.currentTime
    const limit = this.duration || el.duration || 0

    if (this.seekTimer) clearTimeout(this.seekTimer)

    this.seekTimer = null
    this.seekPreview = Math.max(0, Math.min(limit, base + delta))
    this.lastSeek = { target: this.seekPreview, at: now }
    if (!repeating && isBuffered(el.buffered, this.seekPreview)) this.commitSeek()

    return true
  }

  finishSeek(repeated: boolean) {
    if (this.seekPreview === null || !this.lastSeek) return

    // Keep fast taps on an unloaded segment together. A hold has a definite end at keyup.
    const remaining = SEEK_COMMIT_MS - (performance.now() - this.lastSeek.at)

    if (repeated || remaining <= 0) this.commitSeek()
    else this.seekTimer = window.setTimeout(this.commitSeek, remaining)
  }

  private commitSeek() {
    if (this.seekTimer) clearTimeout(this.seekTimer)

    this.seekTimer = null
    const el = this.element

    if (el && this.seekPreview !== null) {
      el.currentTime = this.seekPreview
      if (!isBuffered(el.buffered, this.seekPreview)) this.stream.redirectLoad(this.seekPreview)

      this.position = this.seekPreview
      // timeupdate can arrive only after buffering; keep the bar at the committed target meanwhile.
      this.time = this.seekPreview
    }

    this.seekPreview = null
  }

  selectQuality(quality: QualityPreference) {
    this.error = ''
    const previousSrc = this.src

    this.stream.setQuality(quality)
    if (!this.usesManifest && this.src !== previousSrc) {
      this.resumeAt = this.element?.currentTime ?? this.time
      this.buffering = true
    }
  }

  private recover(reason: StallKind | StreamFailure) {
    if (this.error || this.isTrailer || this.suspended || this.refreshing) return

    const at = this.position
    const network = reason === 'starved' || reason === 'network'
    const auto = this.stream.quality === 'auto'

    // The automatic level may not change at all during an outage. Only nudge it once per stall.
    if (reason === 'starved' && this.usesManifest && this.element?.readyState && !(auto && this.autoStepRequested)) {
      const lower = this.stream.lowerQuality()

      if (lower) {
        this.autoStepRequested = auto
        this.options.notify(`Медленная сеть — пробую ${lower}`)
        this.watchdog.reset()

        return
      }
    }
    if (network && this.refreshedAt === null) {
      this.refreshedAt = at
      void this.refreshLinks(at)

      return
    }
    if (!this.fallback && this.files.some((file) => file.url.http)) {
      // With the stream kind set to MP4 the direct file is already playing: this is a plain restart, not a switch.
      const alreadyDirect = !this.usesManifest && this.src === this.directFile?.url.http

      this.options.notify(alreadyDirect ? 'Перезапускаю воспроизведение' : 'Переключаю на запасной способ воспроизведения')
      this.stream.dispose()
      this.resumeAt = at
      this.fallback = true
      this.buffering = true
      this.watchdog.reset()

      return
    }

    this.error = FAILED_MESSAGE
    this.buffering = false
    // Don't resume behind the error screen if the network comes back by itself; Retry continues.
    this.wantsToPlay = false
    this.element?.pause()
  }

  private async refreshLinks(at: number) {
    this.refreshing = true
    this.buffering = true
    this.watchdog.reset()
    const before = this.src

    this.resumeAt = at
    if (this.usesManifest) this.stream.suspend()

    await this.options.refresh()
    runInAction(() => {
      this.refreshing = false
      if (this.scope.signal.aborted || this.suspended) return

      // While refreshing, only this action may start the stream, even if the URL changed.
      if (this.usesManifest) {
        const url = this.bestFile?.url.hls4

        if (url) this.stream.restart(url, this.position)

        this.resumeAt = null
      } else if (this.element && this.src === before && this.src) {
        this.element.load()
      }

      this.watchdog.reset()
    })
  }

  retry() {
    this.error = ''
    this.wantsToPlay = true
    this.refreshedAt = null
    this.fallback = false
    void this.refreshLinks(this.position)
  }

  dispose() {
    if (this.element) this.unbind(this.element)
    if (this.seekTimer) clearTimeout(this.seekTimer)

    this.scope.dispose()
  }
}
