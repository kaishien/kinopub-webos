import { makeAutoObservable, reaction } from 'mobx'
import type { Video } from '@/services/api/api.types'
import type { TrackMemoryService } from '@/services/track-memory/track-memory.service'
import type { StorageService } from '@/services/storage/storage.service'
import { SubtitlePreferences } from './subtitle-preferences'
import type { UiService } from '@/services/ui/ui.service'
import type { HlsStream, StreamAudio } from '@/shared/lib/hls-stream/hls-stream'
import { Scope } from '@/shared/view-model/use-view-model'
import { SubtitleTracks, type SubtitleKind } from './subtitle-tracks'

export interface PanelOption {
  key: string
  title: string
  active: boolean
  select: () => void
}

export interface PlayerTracksOptions {
  itemId: number
  isTrailer: boolean
  video: () => Video | undefined
  usesManifest: () => boolean
  stream: HlsStream
  memory: TrackMemoryService
  subtitlesByDefault: () => boolean
  ui: UiService
  storage: StorageService
  onSelect: () => void
}

export class PlayerTracks {
  readonly subtitles: SubtitleTracks
  readonly preferences: SubtitlePreferences
  private readonly scope = new Scope()

  constructor(private readonly options: PlayerTracksOptions) {
    this.subtitles = new SubtitleTracks(options.ui)
    this.preferences = new SubtitlePreferences(options.storage, options.onSelect)
    makeAutoObservable<this, 'options' | 'scope'>(
      this,
      { options: false, scope: false, subtitles: false, preferences: false },
      { autoBind: true },
    )
    this.scope.defer(reaction(() => options.stream.audios, this.applyRememberedAudio))
    this.scope.defer(reaction(() => options.stream.subtitles, this.onStreamSubtitles))
    this.scope.defer(reaction(() => options.stream.subtitleCueRevision, this.preferences.sync))
  }

  get hasAudioChoice() {
    return this.options.usesManifest() && this.options.stream.audios.length > 1
  }

  get usesStreamSubtitles() {
    return this.options.usesManifest() && this.options.stream.subtitles.length > 0
  }

  get subtitleList(): SubtitleKind[] {
    return this.usesStreamSubtitles ? this.options.stream.subtitles : (this.options.video()?.subtitles ?? [])
  }

  get hasSubtitles() {
    return this.subtitleList.length > 0
  }

  get selectedSubtitle(): number {
    if (!this.usesStreamSubtitles) return this.subtitles.selected

    return this.options.stream.subtitles.findIndex((track) => track.id === this.options.stream.subtitleId)
  }

  get subtitleLabel() {
    return this.selectedSubtitle >= 0 ? 'Вкл' : 'Выкл'
  }

  get audioLabel() {
    return shortAudioName(this.options.stream.audio?.name ?? '')
  }

  get audioOptions(): PanelOption[] {
    return this.options.stream.audios.map((audio) => ({
      key: String(audio.id),
      title: shortAudioName(audio.name),
      active: audio.id === this.options.stream.audio?.id,
      select: () => this.selectAudio(audio.id),
    }))
  }

  get subtitleOptions(): PanelOption[] {
    const list = this.subtitleList
    const selected = this.selectedSubtitle
    const seen = new Map<string, number>()

    return [
      { key: 'off', title: 'Выключены', active: selected === -1, select: () => this.selectSubtitle(-1) },
      ...SubtitleTracks.order(list).map((index) => {
        const label = SubtitleTracks.label(list[index])
        const count = (seen.get(label) ?? 0) + 1

        seen.set(label, count)

        return {
          key: `${list[index].lang}-${index}`,
          title: count > 1 ? `${label} · ${count}` : label,
          active: index === selected,
          select: () => this.selectSubtitle(index),
        }
      }),
    ]
  }

  get tracksLabel() {
    if (this.hasAudioChoice && this.hasSubtitles) return 'Аудио и субтитры'

    return this.hasAudioChoice ? 'Аудио' : 'Субтитры'
  }

  get hasTracks() {
    return this.hasAudioChoice || this.hasSubtitles
  }

  selectAudio(id: number) {
    const { stream, memory, itemId, isTrailer } = this.options

    stream.setAudio(id)
    const audio = stream.audios.find((track) => track.id === id)

    if (audio && !isTrailer) memory.rememberAudio(itemId, shortAudioName(audio.name))

    this.options.onSelect()
  }

  selectSubtitle(index: number) {
    const track = this.subtitleList[index]

    this.applySubtitle(index)
    if (!this.options.isTrailer) this.options.memory.rememberSubtitle(this.options.itemId, track ? SubtitleTracks.key(track) : null)

    this.options.onSelect()
  }

  attach(element: HTMLVideoElement | null) {
    this.preferences.attach(element)
  }

  onLoaded() {
    this.applyRememberedSubtitles()
  }

  dispose() {
    this.scope.dispose()
    this.subtitles.dispose()
    this.preferences.dispose()
  }

  private applyRememberedSubtitles() {
    if (!this.options.video() || this.options.isTrailer || this.selectedSubtitle !== -1) return

    const remembered = this.options.memory.get(this.options.itemId).subtitle
    const list = this.subtitleList
    let index = -1

    if (remembered) index = list.findIndex((track) => SubtitleTracks.key(track) === remembered)
    else if (remembered === undefined && this.options.subtitlesByDefault())
      index = list.findIndex((track) => track.lang === 'rus' && !track.forced)
    if (index >= 0) this.applySubtitle(index)
  }

  private onStreamSubtitles() {
    if (!this.usesStreamSubtitles) return
    if (this.subtitles.selected >= 0) void this.subtitles.select([], -1)

    this.applyRememberedSubtitles()
  }

  private applySubtitle(index: number) {
    const { stream } = this.options

    if (this.usesStreamSubtitles) stream.setSubtitle(stream.subtitles[index]?.id ?? -1)
    else void this.subtitles.select(this.options.video()?.subtitles ?? [], index)
  }

  private applyRememberedAudio(audios: StreamAudio[]) {
    const remembered = this.options.isTrailer ? undefined : this.options.memory.get(this.options.itemId).audio

    if (!remembered) return

    const match = audios.find((audio) => shortAudioName(audio.name) === remembered)

    if (match && match.id !== this.options.stream.audioId) this.options.stream.setAudio(match.id)
  }
}

function shortAudioName(name: string) {
  return name.replace(/^\d+\.\s*/, '')
}
