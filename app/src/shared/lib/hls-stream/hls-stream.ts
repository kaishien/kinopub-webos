// oxlint-disable import/no-named-as-default, import/no-named-as-default-member -- hls.js exports the class as default; its types only know that
import Hls, {
  ErrorDetails,
  ErrorTypes,
  Events,
  type AudioTrackSwitchedData,
  type AudioTracksUpdatedData,
  type ErrorData,
  type FragmentLoaderConstructor,
  type Level,
  type LevelSwitchedData,
  type MediaPlaylist,
  type SubtitleTracksUpdatedData,
  type SubtitleTrackSwitchData,
} from 'hls.js'
import workerSource from 'hls.js/dist/hls.worker.js?raw'
import { makeAutoObservable, runInAction } from 'mobx'
import type { VideoFile, VideoQuality } from '@/services/api/api.types'
import type { QualityPreference } from '@/services/settings/settings.service'
import { createPlaylistLoader, type PlaylistRequest } from './playlist-loader'
import { reuseBandwidthProbe } from './probe-loader'

export interface StreamVariant {
  level: number
  quality: VideoQuality
  height: number
  bandwidth: number
}

export interface StreamAudio {
  id: number
  name: string
  lang: string
}

/** In-stream HLS4 subtitles: series often have only these, with no external files in the API. */
export interface StreamSubtitle {
  id: number
  lang: string
  forced: boolean
}

/** webOS can't play multichannel audio (AC3, E-AC3, DTS) via MSE though isTypeSupported says yes: each segment buffers a split second and video stalls. */
const UNPLAYABLE_AUDIO = /\b(E-?AC-?3|AC-?3|DTS)\b/i
const UNPLAYABLE_CODEC = /^(ac-3|ec-3|dts)/i

const QUALITY_BY_HEIGHT: Array<[number, VideoQuality]> = [
  [1600, '2160p'],
  [800, '1080p'],
  [500, '720p'],
  [0, '480p'],
]

export const QUALITY_ORDER: VideoQuality[] = ['2160p', '1080p', '720p', '480p']

export function sortedVideoFiles(files: VideoFile[] = []) {
  return files.slice().sort((a, b) => QUALITY_ORDER.indexOf(a.quality as VideoQuality) - QUALITY_ORDER.indexOf(b.quality as VideoQuality))
}

export function shortAudioName(name: string) {
  return name.replace(/^\d+\.\s*/, '')
}

export type StreamFailure = 'network' | 'media' | 'audio'

const SELF_RECOVERY_ATTEMPTS = 2

// A stalled VOD playlist needs fresh signed links. Don't stack loader retries on top of session recovery.
const VOD_PLAYLIST_POLICY = {
  default: {
    maxTimeToFirstByteMs: 4000,
    maxLoadTimeMs: 8000,
    timeoutRetry: null,
    errorRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 500 },
  },
}

const PLAYLIST_TIMEOUTS = new Set<ErrorDetails>([
  ErrorDetails.MANIFEST_LOAD_TIMEOUT,
  ErrorDetails.LEVEL_LOAD_TIMEOUT,
  ErrorDetails.AUDIO_TRACK_LOAD_TIMEOUT,
])
const PLAYLIST_ERRORS = new Set<ErrorDetails>([
  ErrorDetails.MANIFEST_LOAD_ERROR,
  ErrorDetails.LEVEL_LOAD_ERROR,
  ErrorDetails.AUDIO_TRACK_LOAD_ERROR,
])

export class HlsStream {
  variants: StreamVariant[] = []
  audios: StreamAudio[] = []
  quality: QualityPreference
  activeLevel = -1
  audioId = -1
  subtitles: StreamSubtitle[] = []
  subtitleId = -1
  subtitleCueRevision = 0
  failure: StreamFailure | null = null

  private hls: Hls | null = null
  private workerUrl: string | null = null
  private element: HTMLVideoElement | null = null
  private url = ''
  private startPosition = -1
  private networkRetries = 0
  private mediaRetries = 0

  constructor(
    quality: QualityPreference,
    private readonly playlistRequest?: PlaylistRequest,
    private readonly preferredAudio?: () => string | undefined,
  ) {
    this.quality = quality
    makeAutoObservable<
      this,
      'hls' | 'workerUrl' | 'element' | 'url' | 'startPosition' | 'networkRetries' | 'mediaRetries' | 'playlistRequest' | 'preferredAudio'
    >(
      this,
      {
        hls: false,
        workerUrl: false,
        element: false,
        url: false,
        startPosition: false,
        networkRetries: false,
        mediaRetries: false,
        playlistRequest: false,
        preferredAudio: false,
      },
      { autoBind: true },
    )
  }

  get variant(): StreamVariant | undefined {
    const sorted = this.sortedVariants

    if (!sorted.length) return undefined
    if (this.quality === 'auto') return sorted.find((v) => v.level === this.activeLevel) ?? sorted[0]
    if (this.quality === 'max') return sorted[0]

    const wanted = QUALITY_ORDER.indexOf(this.quality)

    return sorted.find((v) => QUALITY_ORDER.indexOf(v.quality) >= wanted) ?? sorted[sorted.length - 1]
  }

  get audio(): StreamAudio | undefined {
    return this.audios.find((a) => a.id === this.audioId) ?? this.audios[0]
  }

  get qualities(): VideoQuality[] {
    return this.sortedVariants.map((v) => v.quality)
  }

  get attached() {
    return this.element !== null
  }

  private get sortedVariants() {
    return this.variants.slice().sort((a, b) => QUALITY_ORDER.indexOf(a.quality) - QUALITY_ORDER.indexOf(b.quality))
  }

  attach(element: HTMLVideoElement | null) {
    if (this.element === element) return

    this.element = element
    if (element && this.hls?.config.startFragPrefetch && !this.hls.media) {
      this.hls.attachMedia(element)

      return
    }

    this.start()
  }

  load(url: string, startPosition = -1, prefetch = false) {
    if (this.url === url) return
    if (!this.element && this.hls) this.dispose()

    this.url = url
    this.startPosition = startPosition
    this.start(prefetch)
  }

  restart(url: string, startPosition: number) {
    this.url = url
    this.startPosition = startPosition
    this.start()
  }

  suspend() {
    this.hls?.stopLoad()
  }

  resume(position: number) {
    this.hls?.startLoad(position, true)
  }

  redirectLoad(target: number) {
    const frag = this.hls?.inFlightFragments.main.frag

    if (!frag?.loader || frag.sn === 'initSegment' || (target >= frag.start && target < frag.end)) return

    // currentTime already points at the target. Discard partial data from the old segment before demuxing the new one.
    this.hls?.startLoad(target, true)
  }

  lowerQuality(): VideoQuality | null {
    const current = this.variant?.quality
    const lower = this.sortedVariants.find((v) => QUALITY_ORDER.indexOf(v.quality) > QUALITY_ORDER.indexOf(current ?? '2160p'))

    if (!lower || !this.hls) return null

    // A one-fragment hint lets ABR climb again after the network recovers.
    if (this.quality === 'auto') this.hls.nextAutoLevel = lower.level
    else this.setQuality(lower.quality)

    return lower.quality
  }

  setQuality(quality: QualityPreference) {
    if (quality === this.quality) return

    this.quality = quality
    // nextLevel keeps the playing fragment. currentLevel flushes the entire buffer.
    if (this.hls && this.variants.length) this.hls.nextLevel = this.level
  }

  setAudio(id: number) {
    this.audioId = id
    if (this.hls) this.hls.audioTrack = id
  }

  setSubtitle(id: number) {
    this.subtitleId = id
    if (!this.hls) return

    this.hls.subtitleTrack = id
    this.hls.subtitleDisplay = id >= 0
  }

  dispose() {
    this.hls?.destroy()
    this.hls = null
    this.element = null
    if (this.workerUrl) URL.revokeObjectURL(this.workerUrl)

    this.workerUrl = null
  }

  private start(prefetch = false) {
    const { element, url } = this

    if ((!element && !prefetch) || !url) return

    this.hls?.destroy()
    this.hls = null
    this.variants = []
    this.activeLevel = -1
    this.failure = null
    this.networkRetries = 0
    this.mediaRetries = 0
    // oxlint-disable-next-line import/no-named-as-default-member -- hls.js types only declare isSupported as static
    if (!Hls.isSupported()) {
      if (element) element.src = url

      return
    }

    // The ESM build needs an explicit worker. A blob works from the TV's file:// origin.
    this.workerUrl ??= URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }))
    const vod = this.startPosition >= 0
    const hls = new Hls({
      ...(vod && { manifestLoadPolicy: VOD_PLAYLIST_POLICY, playlistLoadPolicy: VOD_PLAYLIST_POLICY }),
      pLoader: this.playlistRequest ? createPlaylistLoader(this.playlistRequest) : undefined,
      enableWorker: true,
      workerPath: this.workerUrl,
      // VOD always supplies a position, even at zero. Feed the decoder before the whole segment arrives.
      progressive: vod,
      startFragPrefetch: prefetch,
      maxBufferLength: 40,
      backBufferLength: 30,
      startLevel: -1,
      startPosition: this.startPosition,
    })

    this.hls = hls
    hls.on(Events.MANIFEST_PARSED, this.onManifest)
    hls.on(Events.AUDIO_TRACKS_UPDATED, (_: Events.AUDIO_TRACKS_UPDATED, data: AudioTracksUpdatedData) =>
      this.onAudioTracks(data.audioTracks),
    )
    hls.on(Events.LEVEL_SWITCHED, (_: Events.LEVEL_SWITCHED, data: LevelSwitchedData) => this.onLevelSwitched(data.level))
    hls.on(Events.AUDIO_TRACK_SWITCHED, (_: Events.AUDIO_TRACK_SWITCHED, data: AudioTrackSwitchedData) => this.onAudioSwitched(data.id))
    hls.on(Events.SUBTITLE_TRACKS_UPDATED, (_: Events.SUBTITLE_TRACKS_UPDATED, data: SubtitleTracksUpdatedData) =>
      this.onSubtitleTracks(data.subtitleTracks),
    )
    hls.on(Events.SUBTITLE_TRACK_SWITCH, (_: Events.SUBTITLE_TRACK_SWITCH, data: SubtitleTrackSwitchData) =>
      this.onSubtitleSwitched(data.id),
    )
    hls.on(Events.SUBTITLE_FRAG_PROCESSED, this.onSubtitleCues)
    hls.on(Events.ERROR, (_: Events.ERROR, data: ErrorData) => this.onError(data))
    if (element) hls.attachMedia(element)

    hls.loadSource(url)
  }

  private onManifest() {
    const hls = this.hls

    if (!hls) return

    this.variants = hls.levels.map(toVariant)
    if (hls.config.startFragPrefetch && hls.config.testBandwidth && this.quality === 'auto' && hls.levels.length > 1) {
      hls.config.fLoader = reuseBandwidthProbe(hls.config.loader as FragmentLoaderConstructor)
    }
    if (this.quality !== 'auto' && this.variants.length) hls.loadLevel = this.level
  }

  /** Audio tracks arrive separately from the manifest; drop unplayable ones and move off an unplayable default. */
  private onAudioTracks(tracks: MediaPlaylist[]) {
    this.audios = tracks.filter(isPlayable).map(toAudio)
    const current = this.hls?.audioTrack ?? -1

    if (!this.audios.length) {
      // Every track is multichannel: this path can't play it, the fallback is needed.
      this.failure = 'audio'

      return
    }

    const preferred = this.preferredAudio?.()
    const match = preferred && this.audios.find((audio) => shortAudioName(audio.name) === preferred)

    if (match && match.id !== current) this.setAudio(match.id)
    else if (this.audios.some((audio) => audio.id === current)) this.audioId = current
    else this.setAudio(this.audios[0].id)
  }

  /** hls.js auto-enables DEFAULT=YES tracks; keep only the viewer's choice, including across stream restarts. */
  private onSubtitleTracks(tracks: MediaPlaylist[]) {
    this.subtitles = tracks.map(toSubtitle)
    this.setSubtitle(this.subtitles.some((track) => track.id === this.subtitleId) ? this.subtitleId : -1)
  }

  private onSubtitleCues() {
    this.subtitleCueRevision++
  }

  private onSubtitleSwitched(id: number) {
    this.subtitleId = id
  }

  private onLevelSwitched(level: number) {
    this.activeLevel = level
  }

  private onAudioSwitched(id: number) {
    this.audioId = id
  }

  private get level() {
    return this.quality === 'auto' ? -1 : (this.variant?.level ?? -1)
  }

  private onError(data: ErrorData) {
    if (!this.hls || this.failure) return

    // hls.js can report the first timeout as non-fatal and keep retrying the same CDN.
    const network = data.type === ErrorTypes.NETWORK_ERROR
    const expired = [401, 403, 410].includes(data.response?.code ?? 0)
    const playlistFailed = PLAYLIST_TIMEOUTS.has(data.details) || (PLAYLIST_ERRORS.has(data.details) && (data.fatal || expired))
    const refresh =
      this.startPosition >= 0 && network && (playlistFailed || (expired && (data.frag?.type === 'main' || data.frag?.type === 'audio')))

    if (!data.fatal && !(refresh && (!this.element || this.element.readyState < 3))) return
    if (!this.element && this.hls.config.startFragPrefetch) {
      this.failure = network ? 'network' : 'media'
      this.dispose()

      return
    }
    if (network && !refresh && this.networkRetries < SELF_RECOVERY_ATTEMPTS) {
      this.networkRetries++
      this.hls.startLoad()

      return
    }
    if (data.type === ErrorTypes.MEDIA_ERROR && this.mediaRetries < SELF_RECOVERY_ATTEMPTS) {
      this.mediaRetries++
      this.hls.recoverMediaError()

      return
    }

    runInAction(() => {
      this.failure = network ? 'network' : 'media'
    })
  }
}

function toVariant(level: Level, index: number): StreamVariant {
  return {
    level: index,
    quality: QUALITY_BY_HEIGHT.find(([min]) => level.height >= min)?.[1] ?? '480p',
    height: level.height,
    bandwidth: level.bitrate,
  }
}

function isPlayable(track: MediaPlaylist): boolean {
  return !UNPLAYABLE_AUDIO.test(track.name ?? '') && !UNPLAYABLE_CODEC.test(track.audioCodec ?? '')
}

function toAudio(track: MediaPlaylist): StreamAudio {
  return { id: track.id, name: track.name || `Дорожка ${track.id + 1}`, lang: track.lang ?? '' }
}

function toSubtitle(track: MediaPlaylist): StreamSubtitle {
  return { id: track.id, lang: track.lang ?? '', forced: track.forced || /forced/i.test(track.name ?? '') }
}
