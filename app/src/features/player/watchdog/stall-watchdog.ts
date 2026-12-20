const CHECK_MS = 1000
const STALL_MS = 12000
const DECODER_STALL_MS = 6000
const MAX_BUFFERING_MS = 45000
const STARVED_BUFFER_S = 2

/** starved: no data (network, quality too high); stuck: data is buffered but frames don't advance (decoder). */
export type StallKind = 'starved' | 'stuck'

export interface StallWatchdogOptions {
  element: () => HTMLVideoElement | null
  active: () => boolean
  onStall: (kind: StallKind) => void
}

/** Playback can hang without any error (browser silently waits for data or can't decode), so watch currentTime instead. */
export class StallWatchdog {
  private lastTime = -1
  private lastBufferEnd = -1
  private stalledAt = performance.now()
  private lastProgressAt = performance.now()
  private frozenSince: number | null = null
  private readonly timer: number

  constructor(private readonly options: StallWatchdogOptions) {
    this.timer = window.setInterval(this.check, CHECK_MS)
  }

  reset() {
    this.frozenSince = null
    this.lastTime = -1
    this.lastBufferEnd = -1
    this.stalledAt = performance.now()
    this.lastProgressAt = performance.now()
  }

  dispose() {
    clearInterval(this.timer)
  }

  private readonly check = () => {
    const el = this.options.element()

    if (!el || !this.options.active() || el.ended) {
      this.reset()

      return
    }
    if (Math.abs(el.currentTime - this.lastTime) > 0.05) {
      this.frozenSince = null
      this.lastTime = el.currentTime
      this.lastProgressAt = performance.now()
      this.stalledAt = this.lastProgressAt
      this.lastBufferEnd = usefulBufferEnd(el)

      return
    }

    const kind = classify(el)
    const end = usefulBufferEnd(el)
    const now = performance.now()

    // Downloading another part of the file cannot complete this seek. Only count data at the target.
    if ((el.seeking || kind === 'starved') && end > this.lastBufferEnd + 0.05) this.lastProgressAt = now

    this.lastBufferEnd = end

    // Only shorten the wait for continuous, playable data at the playhead. A gap or a seek can still need the network.
    const ready = !el.paused && !el.seeking && el.readyState >= 3 && el.currentTime > 0 && end - el.currentTime >= STARVED_BUFFER_S

    this.frozenSince = ready ? (this.frozenSince ?? now) : null
    const frozen = this.frozenSince !== null && now - this.frozenSince >= DECODER_STALL_MS

    if (!frozen && now - this.lastProgressAt < STALL_MS && now - this.stalledAt < MAX_BUFFERING_MS) return

    this.reset()
    this.options.onStall(kind)
  }
}

function usefulBufferEnd(el: HTMLVideoElement): number {
  for (let i = 0; i < el.buffered.length; i++) {
    if (el.buffered.start(i) <= el.currentTime + 0.5 && el.buffered.end(i) >= el.currentTime) return el.buffered.end(i)
  }

  return el.currentTime
}

/** Data buffered ahead (contiguous or past a gap) but frames stuck means it isn't decodable; unsupported audio tracks looked like this. */
function classify(el: HTMLVideoElement): StallKind {
  const { buffered, currentTime } = el

  for (let i = 0; i < buffered.length; i++) {
    const start = buffered.start(i)
    const end = buffered.end(i)

    if (start <= currentTime + 0.5 && end > currentTime) return end - currentTime < STARVED_BUFFER_S ? 'starved' : 'stuck'
    if (start > currentTime + 0.5) return 'stuck'
  }

  return 'starved'
}
