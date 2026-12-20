/** Key throttle and horizontal glide duration (`--glide` in global.css). */
export const KEY_REPEAT_MS = 140

const GLIDE_WINDOW_MS = 260
const MAX_GLIDE_MS = 200
// Allow roughly one frame of jitter between focus changes without a long coast on release.
const FRAME_MARGIN_MS = 16

export class GlideDetector {
  private lastStepAt = -Infinity
  private lastDirection = 0
  private interval = 0

  step(direction = 1): boolean {
    const now = performance.now()
    const interval = now - this.lastStepAt
    const gliding = direction === this.lastDirection && interval < GLIDE_WINDOW_MS

    this.interval = interval
    this.lastStepAt = now
    this.lastDirection = direction

    return gliding
  }

  get durationMs() {
    return Math.min(MAX_GLIDE_MS, Math.max(KEY_REPEAT_MS, Math.round(this.interval) + FRAME_MARGIN_MS))
  }

  reset() {
    this.lastStepAt = -Infinity
  }
}
