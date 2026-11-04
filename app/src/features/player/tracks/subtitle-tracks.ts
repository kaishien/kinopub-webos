import { makeAutoObservable, runInAction } from 'mobx'
import type { SubtitleTrack } from '@/services/api/api.types'
import type { UiService } from '@/services/ui/ui.service'
import { languageName } from '@/shared/lib/language'

export interface SubtitleKind {
  lang: string
  forced: boolean
}

const PRIORITY = ['rus', 'eng', 'ukr']

export class SubtitleTracks {
  selected = -1
  url = ''
  label = ''
  lang = ''
  private objectUrl = ''
  private request: AbortController | null = null
  private generation = 0
  private disposed = false

  constructor(private readonly ui: UiService) {
    makeAutoObservable<this, 'objectUrl' | 'ui' | 'request' | 'generation' | 'disposed'>(
      this,
      { objectUrl: false, ui: false, request: false, generation: false, disposed: false },
      { autoBind: true },
    )
  }

  static label(track: SubtitleKind) {
    return `${languageName(track.lang)}${track.forced ? ' · только надписи' : ''}`
  }

  static key(track: SubtitleKind) {
    return `${track.lang}${track.forced ? ':forced' : ''}`
  }

  static order(tracks: SubtitleKind[]): number[] {
    return tracks
      .map((track, index) => ({ track, index }))
      .slice()
      .sort((a, b) => rank(a.track) - rank(b.track) || SubtitleTracks.label(a.track).localeCompare(SubtitleTracks.label(b.track), 'ru'))
      .map(({ index }) => index)
  }

  async select(tracks: SubtitleTrack[], index: number) {
    if (this.disposed) return

    this.request?.abort()
    const generation = ++this.generation
    const track = tracks[index]

    this.selected = track ? index : -1
    this.revoke()
    this.url = ''
    if (!track) return

    const request = new AbortController()

    this.request = request
    try {
      const vtt = await toVtt(track.url, request.signal)

      if (this.disposed || generation !== this.generation) {
        URL.revokeObjectURL(vtt)

        return
      }

      runInAction(() => {
        this.objectUrl = vtt
        this.url = vtt
        this.label = SubtitleTracks.label(track)
        this.lang = track.lang
      })
    } catch {
      if (this.disposed || generation !== this.generation || request.signal.aborted) return

      this.ui.showToast('Субтитры не загрузились')
      runInAction(() => {
        this.selected = -1
      })
    } finally {
      if (generation === this.generation) this.request = null
    }
  }

  private revoke() {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl)

    this.objectUrl = ''
  }

  dispose() {
    this.disposed = true
    this.generation++
    this.request?.abort()
    this.request = null
    this.revoke()
    this.url = ''
    this.selected = -1
  }
}

function rank(track: SubtitleKind) {
  const priority = PRIORITY.indexOf(track.lang)

  return (priority < 0 ? PRIORITY.length : priority) * 2 + (track.forced ? 1 : 0)
}

async function toVtt(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal })

  if (!response.ok) throw new Error('Subtitle request failed')

  const text = await response.text()
  const vtt = text.startsWith('WEBVTT') ? text : `WEBVTT\n\n${text.replace(/\r/g, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`

  return URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }))
}
