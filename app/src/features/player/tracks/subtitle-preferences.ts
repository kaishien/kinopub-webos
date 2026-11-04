import { makeAutoObservable } from 'mobx'
import type { StorageService } from '@/services/storage/storage.service'

const STORAGE_KEY = 'subtitle-preferences'
const SIZES = ['small', 'medium', 'large'] as const

type SubtitleSize = (typeof SIZES)[number]
interface Preferences {
  size: SubtitleSize
  background: boolean
  delay: number
}

const DEFAULTS: Preferences = { size: 'medium', background: true, delay: 0 }

export class SubtitlePreferences {
  size: SubtitleSize
  background: boolean
  delay: number
  private element: HTMLVideoElement | null = null
  private readonly originals = new WeakMap<TextTrackCue, { start: number; end: number }>()

  constructor(
    private readonly storage: StorageService,
    private readonly onChange: () => void,
  ) {
    const saved = storage.get<Partial<Preferences> | null>(STORAGE_KEY, null)

    this.size = SIZES.includes(saved?.size as SubtitleSize) ? saved!.size! : DEFAULTS.size
    this.background = typeof saved?.background === 'boolean' ? saved.background : DEFAULTS.background
    this.delay = typeof saved?.delay === 'number' && Number.isFinite(saved.delay) ? clampDelay(saved.delay) : DEFAULTS.delay
    makeAutoObservable<this, 'storage' | 'onChange' | 'element' | 'originals'>(
      this,
      { storage: false, onChange: false, element: false, originals: false },
      { autoBind: true },
    )
  }

  get delayLabel() {
    return `${this.delay > 0 ? '+' : ''}${this.delay.toFixed(1).replace('.', ',')} с`
  }

  get sizeLabel() {
    return { small: 'Малый', medium: 'Средний', large: 'Крупный' }[this.size]
  }

  stepSize(direction: -1 | 1) {
    this.setSize(SIZES[(SIZES.indexOf(this.size) + direction + SIZES.length) % SIZES.length])
  }

  setSize(size: SubtitleSize) {
    this.size = size
    this.save()
  }

  toggleBackground() {
    this.background = !this.background
    this.save()
  }

  changeDelay(delta: number) {
    if (!Number.isFinite(delta)) return

    this.delay = clampDelay(this.delay + delta)
    this.sync()
    this.save()
  }

  resetDelay() {
    this.delay = 0
    this.sync()
    this.save()
  }

  attach(element: HTMLVideoElement | null) {
    if (this.element === element) return

    this.detach()
    this.element = element
    // Some unit-test video doubles have no TextTrackList.
    element?.textTracks?.addEventListener('addtrack', this.sync)
    element?.textTracks?.addEventListener('change', this.sync)
    element?.addEventListener('load', this.sync, true)
    element?.addEventListener('loadedmetadata', this.sync)
    this.sync()
  }

  sync() {
    const tracks = this.element?.textTracks

    if (!tracks) return

    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i]

      if (track.kind !== 'subtitles' && track.kind !== 'captions') continue

      const cues = Array.from(track.cues ?? [])

      // Changing startTime can reorder the live cue list, so iterate a snapshot.
      for (const cue of cues) {
        let original = this.originals.get(cue)

        if (!original) {
          original = { start: cue.startTime, end: cue.endTime }
          this.originals.set(cue, original)
        }

        cue.startTime = Math.max(0, original.start + this.delay)
        cue.endTime = Math.max(0, original.end + this.delay)
      }
    }
  }

  dispose() {
    this.detach()
  }

  private detach() {
    this.element?.textTracks?.removeEventListener('addtrack', this.sync)
    this.element?.textTracks?.removeEventListener('change', this.sync)
    this.element?.removeEventListener('load', this.sync, true)
    this.element?.removeEventListener('loadedmetadata', this.sync)
    this.element = null
  }

  private save() {
    this.storage.set(STORAGE_KEY, { size: this.size, background: this.background, delay: this.delay })
    this.onChange()
  }
}

function clampDelay(delay: number) {
  return Math.max(-10, Math.min(10, Math.round(delay * 2) / 2))
}
