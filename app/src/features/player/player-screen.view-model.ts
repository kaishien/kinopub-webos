import { makeAutoObservable, reaction, untracked } from 'mobx'
import { Query } from 'mobx-tanstack-query'
import type { Item, Video } from '@/services/api/api.types'
import type { Services } from '@/services/services'
import type { QualityPreference } from '@/services/settings/settings.service'
import { episodeLabel, splitTitle } from '@/shared/lib/format'
import { Scope } from '@/shared/view-model/use-view-model'
import { sortedVideoFiles } from '@/shared/lib/hls-stream/hls-stream'
import { link } from '@/app/routes'
import { itemQueryKey } from '@/services/query/item-query-key'
import { NextUp } from './next-up/next-up'
import { PlaybackSession } from './playback/playback-session'
import { PlayerHud, HUD_MS, PANEL_MS, type HudTarget, type PlayerPanelKind } from './hud/player-hud'
import { WatchProgress } from './progress/watch-progress'
import { PlayerTracks, type PanelOption } from './tracks/player-tracks'

export type { HudTarget, PlayerPanel, PlayerPanelKind } from './hud/player-hud'
export type { PanelOption } from './tracks/player-tracks'

// The API normally tries multiple hosts. Don't block playback on the entire sequence during recovery.
const LINK_REFRESH_TIMEOUT_MS = 8000

export interface PlayerParams {
  itemId: number
  videoId: number
  startTime: number
  quality?: QualityPreference
  trailerUrl?: string
  autoplayChain?: number
}

export interface EpisodeSeason {
  number: number
  videos: Video[]
}

/** Screen facade: composes player behavior and exposes presentation data and actions to the view. */
export class PlayerScreenViewModel {
  private readonly scope = new Scope()
  readonly item: Query<Item>
  readonly nextUp: NextUp
  private readonly playback: PlaybackSession
  private readonly hud: PlayerHud
  private readonly tracks: PlayerTracks
  private readonly watchProgress: WatchProgress

  constructor(
    private readonly services: Services,
    readonly params: PlayerParams,
  ) {
    const { api, queryClient, settings, ui, trackMemory, storage, playbackProgress } = services

    this.item = new Query<Item>({
      queryClient,
      abortSignal: this.scope.signal,
      queryKey: itemQueryKey(params.itemId),
      queryFn: ({ signal }) => api.item(params.itemId, signal),
    })

    this.nextUp = new NextUp({
      hasNext: () => !!this.next,
      autoplay: () => settings.values.autoplayNext,
      chain: params.autoplayChain ?? 0,
      advance: (auto) => this.playNext(auto),
      pause: () => this.playback.pause(),
    })

    this.playback = new PlaybackSession({
      startTime: params.startTime,
      stream: services.videoPreload.open({
        itemId: params.itemId,
        videoId: params.videoId,
        url: !params.trailerUrl && settings.values.stream === 'hls4' ? sortedVideoFiles(this.video?.files)[0]?.url.hls4 : undefined,
        position: params.startTime,
        quality: params.quality ?? settings.values.quality,
      }),
      trailerUrl: params.trailerUrl,
      files: () => this.video?.files ?? [],
      streamKind: () => settings.values.stream,
      refresh: async () => {
        const timer = setTimeout(() => {
          if (!this.scope.signal.aborted) void queryClient.cancelQueries({ queryKey: itemQueryKey(params.itemId), exact: true })
        }, LINK_REFRESH_TIMEOUT_MS)

        try {
          await this.item.refetch()
        } finally {
          clearTimeout(timer)
        }
      },
      notify: (message) => ui.showToast(message),
      onTime: (time, duration, previewing) => this.onTime(time, duration, previewing),
      onPlay: () => this.hud.cancelPauseScreen(),
      onPause: () => {
        this.watchProgress.markTime(true)
        this.hud.schedulePauseScreen()
      },
      onLoaded: () => this.tracks.onLoaded(),
      onEnded: () => this.onEnded(),
    })

    this.hud = new PlayerHud({
      playing: () => this.playback.playing,
      error: () => this.playback.error,
      isTrailer: () => this.isTrailer,
      nextUp: this.nextUp,
      exit: () => this.exit(),
      togglePlay: () => this.togglePlay(),
      seek: (delta, repeating) => this.seekBy(delta, repeating),
      finishSeek: (repeated) => this.finishSeek(repeated),
    })

    this.tracks = new PlayerTracks({
      itemId: params.itemId,
      isTrailer: this.isTrailer,
      video: () => this.video,
      usesManifest: () => this.playback.usesManifest,
      stream: this.playback.stream,
      memory: trackMemory,
      storage,
      subtitlesByDefault: () => settings.values.subtitlesByDefault,
      ui,
      onSelect: () => this.hud.show(PANEL_MS),
    })

    this.watchProgress = new WatchProgress({
      itemId: params.itemId,
      isTrailer: this.isTrailer,
      video: () => this.video,
      season: () => this.season,
      time: () => this.playback.currentTime,
      progress: playbackProgress,
      api,
      queryClient,
    })

    makeAutoObservable<this, 'services' | 'scope' | 'playback' | 'hud' | 'tracks' | 'watchProgress'>(
      this,
      {
        services: false,
        scope: false,
        params: false,
        item: false,
        nextUp: false,
        playback: false,
        hud: false,
        tracks: false,
        watchProgress: false,
      },
      { autoBind: true },
    )
    this.scope.defer(this.nextUp.dispose)
    this.scope.defer(this.tracks.dispose)
    this.scope.defer(this.playback.dispose)
    this.scope.defer(this.hud.dispose)
  }

  /** Shared history and remote input belong to the committed screen, never a retried React render. */
  mount() {
    const { playbackProgress, remote, settings, videoPreload } = this.services
    const { params } = this

    this.scope.defer(
      reaction(
        () => this.video?.id,
        () => {
          if (this.video && !this.isTrailer)
            playbackProgress.start(params.itemId, this.video, params.startTime, this.season || undefined, this.item.data)
        },
        { fireImmediately: true },
      ),
    )
    this.scope.defer(
      videoPreload.watch(() => {
        if (!this.nextUp.visible || !this.usesManifest || this.error) return null
        if (this.nextUp.phase === 'credits' && !this.playback.bufferedToEnd) return null

        const next = this.next

        if (!next) return null

        // playNext starts at zero with the configured quality, including across seasons.
        return {
          itemId: params.itemId,
          videoId: next.video.id,
          url: sortedVideoFiles(next.video.files)[0]?.url.hls4,
          position: 0,
          quality: settings.values.quality,
        }
      }, 0),
    )
    this.scope.defer(remote.push(this.hud.onKey))
    window.addEventListener('keyup', this.hud.onKeyUp, true)
    this.scope.defer(() => window.removeEventListener('keyup', this.hud.onKeyUp, true))
  }

  get stream() {
    return this.playback.stream
  }

  get playing() {
    return this.playback.playing
  }

  get buffering() {
    return this.playback.buffering
  }

  get time() {
    return this.playback.time
  }

  get duration() {
    return this.playback.duration
  }

  get error() {
    return this.playback.error
  }

  get seekPreview() {
    return this.playback.seekPreview
  }

  get fallback() {
    return this.playback.fallback
  }

  get usesManifest() {
    return this.playback.usesManifest
  }

  get files() {
    return this.playback.files
  }

  get bestFile() {
    return this.playback.bestFile
  }

  get directFile() {
    return this.playback.directFile
  }

  get src() {
    return this.playback.src
  }

  get hasSource() {
    return this.playback.hasSource
  }

  get currentQuality() {
    return this.playback.currentQuality
  }

  get qualities() {
    return this.playback.qualities
  }

  get hasQualityChoice() {
    return this.playback.hasQualityChoice
  }

  get shownTime() {
    return this.playback.shownTime
  }

  get progress() {
    return this.playback.progress
  }

  get remaining() {
    return this.playback.remaining
  }

  get timeline() {
    // Keep the bar mounted for focus and fade-out, without subscribing to time while hidden.
    const read = () => ({ progress: this.progress, shownTime: this.shownTime, remaining: this.remaining })

    return this.hudVisible && !this.panel ? read() : untracked(read)
  }

  get hudVisible() {
    return this.hud.hudVisible
  }

  get hudTarget() {
    return this.hud.hudTarget
  }

  get flash() {
    return this.hud.flash
  }

  get panel() {
    return this.hud.panel
  }

  get pauseScreen() {
    return this.hud.pauseScreen
  }

  get subtitleSettings() {
    return this.tracks.preferences
  }

  get subtitles() {
    return this.tracks.subtitles
  }

  get hasAudioChoice() {
    return this.tracks.hasAudioChoice
  }

  get usesStreamSubtitles() {
    return this.tracks.usesStreamSubtitles
  }

  get subtitleList() {
    return this.tracks.subtitleList
  }

  get hasSubtitles() {
    return this.tracks.hasSubtitles
  }

  get selectedSubtitle() {
    return this.tracks.selectedSubtitle
  }

  get subtitleLabel() {
    return this.tracks.subtitleLabel
  }

  get audioLabel() {
    return this.tracks.audioLabel
  }

  get audioOptions() {
    return this.tracks.audioOptions
  }

  get subtitleOptions() {
    return this.tracks.subtitleOptions
  }

  get tracksLabel() {
    return this.tracks.tracksLabel
  }

  get hasTracks() {
    return this.tracks.hasTracks
  }

  get isTrailer() {
    return !!this.params.trailerUrl
  }

  private get current() {
    const item = this.item.data

    if (!item) return undefined

    // Locate both videos once per item refresh, without flattening the series on playback ticks.
    const seasons = (item.seasons ?? [{ number: 0, episodes: item.videos ?? [] }]).filter((s) => s.episodes.length)

    if (!seasons.length) return undefined

    let seasonIndex = 0
    let episodeIndex = 0

    for (const [i, season] of seasons.entries()) {
      const index = season.episodes.findIndex((video) => video.id === this.params.videoId)

      if (index < 0) continue

      seasonIndex = i
      episodeIndex = index
      break
    }

    const season = seasons[seasonIndex]
    const nextVideo = season.episodes[episodeIndex + 1]
    const nextSeason = nextVideo ? season : seasons[seasonIndex + 1]

    return {
      video: season.episodes[episodeIndex],
      season: season.number,
      next: nextSeason ? { video: nextVideo ?? nextSeason.episodes[0], season: nextSeason.number } : null,
    }
  }

  get video(): Video | undefined {
    return this.current?.video
  }

  get season(): number {
    return this.current?.season ?? 0
  }

  get title() {
    const title = splitTitle(this.item.data?.title ?? '').ru

    return this.isTrailer ? `Трейлер: ${title}` : title
  }

  get plot(): string {
    return this.isTrailer ? '' : (this.item.data?.plot ?? '')
  }

  get subtitle(): string {
    const video = this.video

    if (!video || this.isTrailer) return ''

    const label = video.snumber || video.number > 0 ? episodeLabel(video.snumber, video.number) : ''

    return [label, video.title].filter(Boolean).join(' · ')
  }

  get next(): { video: Video; season: number } | null {
    return this.isTrailer ? null : (this.current?.next ?? null)
  }

  get episodeSeasons(): EpisodeSeason[] {
    const item = this.item.data

    if (!item || this.isTrailer) return []
    if (item.seasons) return item.seasons.map((season) => ({ number: season.number, videos: season.episodes }))

    return (item.videos?.length ?? 0) > 1 ? [{ number: 0, videos: item.videos! }] : []
  }

  get hasEpisodes() {
    return this.episodeSeasons.reduce((total, season) => total + season.videos.length, 0) > 1
  }

  get qualityOptions(): PanelOption[] {
    const options: PanelOption[] = this.qualities.map((quality) => ({
      key: quality,
      title: quality === '2160p' ? '2160p · 4K' : quality,
      active: this.stream.quality !== 'auto' && quality === this.currentQuality,
      select: () => this.selectQuality(quality),
    }))

    if (this.usesManifest)
      options.unshift({ key: 'auto', title: 'Авто', active: this.stream.quality === 'auto', select: () => this.selectQuality('auto') })

    return options
  }

  get panelColumns(): { key: string; title: string; options: PanelOption[] }[] {
    if (this.panel === 'quality') return [{ key: 'quality', title: 'Качество', options: this.qualityOptions }]

    const columns = []

    if (this.hasAudioChoice) columns.push({ key: 'audio', title: 'Аудио', options: this.audioOptions })
    if (this.hasSubtitles) columns.push({ key: 'subtitles', title: 'Субтитры', options: this.subtitleOptions })

    return columns
  }

  get qualityLabel() {
    const current = this.currentQuality

    return this.usesManifest && this.stream.quality === 'auto' ? `Авто${current ? ` · ${current}` : ''}` : current
  }

  attach(element: HTMLVideoElement | null) {
    // React clears the video ref before the effect cleanup calls dispose().
    if (!element) this.watchProgress.markTime(true)

    this.tracks.attach(element)
    this.playback.attach(element)
  }

  togglePlay() {
    const flash = this.playback.togglePlay()

    if (!flash) return

    this.hud.showFlash(flash)
    this.hud.show()
  }

  onPointerMove() {
    this.hud.onPointerMove()
  }

  onPointerClick() {
    this.hud.onPointerClick()
  }

  seekToFraction(fraction: number) {
    if (this.playback.seekToFraction(fraction)) this.hud.show(HUD_MS, 'bar')
  }

  seekBy(delta: number, repeating = false) {
    if (this.playback.seekBy(delta, repeating)) this.hud.show(HUD_MS, 'bar')
  }

  finishSeek(repeated = false) {
    this.playback.finishSeek(repeated)
  }

  retry() {
    this.playback.retry()
  }

  showHud(ms?: number, target?: HudTarget) {
    this.hud.show(ms, target)
  }

  openPanel(panel: PlayerPanelKind) {
    this.hud.openPanel(panel)
  }

  closePanel() {
    this.hud.closePanel()
  }

  selectAudio(id: number) {
    this.tracks.selectAudio(id)
  }

  selectSubtitle(index: number) {
    this.tracks.selectSubtitle(index)
  }

  selectQuality(quality: QualityPreference) {
    this.playback.selectQuality(quality)
    this.hud.closePanel()
  }

  onBarArrow(direction: string): boolean {
    // Horizontal keys are handled in capture, before spatial navigation throttles separate presses.
    return direction === 'down'
  }

  openEpisodes() {
    this.openPanel('episodes')
  }

  openTracks() {
    this.openPanel('tracks')
  }

  openSubtitleSettings() {
    this.openPanel('subtitle-settings')
  }

  openQuality() {
    this.openPanel('quality')
  }

  playEpisode(video: Video) {
    if (video.id === this.video?.id) {
      this.closePanel()

      return
    }

    void this.services.router.replace(
      link.player(this.params.itemId, video.id, { t: this.services.playbackProgress.resume(this.params.itemId, video) }),
    )
  }

  playNext(auto = false) {
    const next = this.next

    if (!next) return
    if (this.nextUp.visible) this.watchProgress.markWatched()

    const autoplayChain = auto ? this.nextUp.nextChain : 0

    void this.services.router.replace(link.player(this.params.itemId, next.video.id), { state: { autoplayChain } })
  }

  exit() {
    this.services.router.back()
  }

  private onTime(time: number, duration: number, previewing: boolean) {
    this.watchProgress.markTime(false)
    if (this.isTrailer || previewing) return

    const wasVisible = this.nextUp.visible

    this.nextUp.onTime(time, duration)
    if (this.nextUp.visible && !wasVisible) this.hud.hide()
  }

  private onEnded() {
    this.watchProgress.markWatched()
    if (this.isTrailer || !this.nextUp.onEnded()) {
      this.exit()

      return
    }

    this.hud.hide()
  }

  dispose() {
    this.watchProgress.markTime(true)
    this.scope.dispose()
    this.watchProgress.dispose()
  }
}
