import { describe, expect, it, vi } from 'vitest'
import { StorageService } from '@/services/storage/storage.service'
import { SubtitlePreferences } from './subtitle-preferences'

function element(initial: Array<{ startTime: number; endTime: number }> = []) {
  const list = new EventTarget() as TextTrackList
  const track = { kind: 'subtitles', cues: initial }

  Object.assign(list, { 0: track, length: 1 })
  const video = new EventTarget() as HTMLVideoElement

  Object.assign(video, { textTracks: list })

  return { video, list, track }
}

function setup() {
  const storage = new StorageService()
  const onChange = vi.fn()
  const settings = new SubtitlePreferences(storage, onChange)

  return { storage, onChange, settings }
}

describe('subtitle preferences', () => {
  it('persists size, background and delay and restores them for another player', () => {
    const { storage, onChange, settings } = setup()

    settings.setSize('large')
    settings.toggleBackground()
    settings.changeDelay(1.5)
    const restored = new SubtitlePreferences(storage, vi.fn())

    expect(restored.size).toBe('large')
    expect(restored.background).toBe(false)
    expect(restored.delay).toBe(1.5)
    expect(restored.delayLabel).toBe('+1,5 с')
    expect(onChange).toHaveBeenCalledTimes(3)
  })

  it('validates stored preferences and clamps delay', () => {
    const storage = new StorageService()

    storage.set('subtitle-preferences', { size: 'huge', background: 'no', delay: 999 })
    const settings = new SubtitlePreferences(storage, vi.fn())

    expect(settings.size).toBe('medium')
    expect(settings.background).toBe(true)
    expect(settings.delay).toBe(10)
    settings.changeDelay(-50)
    expect(settings.delay).toBe(-10)
    settings.changeDelay(Number.NaN)
    expect(settings.delay).toBe(-10)
  })

  it('steps size in both directions and persists wrapping at each end', () => {
    const { storage, settings } = setup()

    settings.setSize('small')
    settings.stepSize(-1)
    expect(settings.size).toBe('large')
    settings.stepSize(1)
    expect(settings.size).toBe('small')
    expect(new SubtitlePreferences(storage, vi.fn()).size).toBe('small')
  })

  it('shifts cues relative to original timestamps rather than accumulating shifts', () => {
    const { settings } = setup()
    const cue = { startTime: 10, endTime: 12 }
    const { video } = element([cue])

    settings.attach(video)
    settings.changeDelay(2)
    expect(cue).toEqual({ startTime: 12, endTime: 14 })
    settings.changeDelay(-3)
    expect(cue).toEqual({ startTime: 9, endTime: 11 })
    settings.sync()
    expect(cue).toEqual({ startTime: 9, endTime: 11 })
    settings.resetDelay()
    expect(cue).toEqual({ startTime: 10, endTime: 12 })
    settings.dispose()
  })

  it('applies the chosen delay to newly appended HLS cues without shifting older ones twice', () => {
    const { settings } = setup()
    const cue = { startTime: 10, endTime: 12 }
    const { video, track } = element([cue])

    settings.changeDelay(1)
    settings.attach(video)
    const next = { startTime: 20, endTime: 23 }

    track.cues.push(next)
    settings.sync()

    expect(cue).toEqual({ startTime: 11, endTime: 13 })
    expect(next).toEqual({ startTime: 21, endTime: 24 })
    settings.dispose()
  })

  it('handles external track load and track changes, and detaches listeners on element replacement/dispose', () => {
    const { settings } = setup()
    const first = element()
    const second = element()

    settings.changeDelay(-0.5)
    settings.attach(first.video)
    const cue = { startTime: 2, endTime: 4 }

    first.track.cues.push(cue)
    first.video.dispatchEvent(new Event('load'))
    expect(cue.startTime).toBe(1.5)

    settings.attach(second.video)
    const late = { startTime: 5, endTime: 6 }

    first.track.cues.push(late)
    first.video.dispatchEvent(new Event('load'))
    expect(late.startTime).toBe(5)
    const current = { startTime: 8, endTime: 10 }

    second.track.cues.push(current)
    second.list.dispatchEvent(new Event('change'))
    expect(current.startTime).toBe(7.5)

    settings.dispose()
    const disposed = { startTime: 12, endTime: 14 }

    second.track.cues.push(disposed)
    second.list.dispatchEvent(new Event('addtrack'))
    expect(disposed.startTime).toBe(12)
  })

  it('clamps cues before time zero and leaves metadata cues untouched', () => {
    const { settings } = setup()
    const cue = { startTime: 0.2, endTime: 2 }
    const { video, track } = element([cue])

    settings.changeDelay(-1)
    settings.attach(video)
    expect(cue).toEqual({ startTime: 0, endTime: 1 })
    track.kind = 'metadata'
    settings.changeDelay(2)
    expect(cue).toEqual({ startTime: 0, endTime: 1 })
    settings.dispose()
  })
})
