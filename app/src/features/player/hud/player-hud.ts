import { getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation'
import { makeAutoObservable } from 'mobx'
import { RemoteKey, RemoteService } from '@/services/remote/remote.service'
import { KEY_REPEAT_MS } from '@/shared/ui/motion'
import type { NextUp } from '../next-up/next-up'

export type PlayerPanelKind = 'tracks' | 'quality' | 'episodes' | 'subtitle-settings'
export type PlayerPanel = null | PlayerPanelKind
/** What gets focus when the HUD appears: the progress bar, or the button whose panel was just closed. */
export type HudTarget = 'bar' | Exclude<PlayerPanelKind, 'subtitle-settings'>

export const HUD_MS = 4000
export const PANEL_MS = 30000
export const BAR_FOCUS_KEY = 'PLAYER-bar'
const SEEK_STEP_MIN = 10
const SEEK_STEP_MAX = 120
const FLASH_MS = 700
const PAUSE_SCREEN_MS = 8000
/** Magic Remote OK may arrive as both a click and an Enter key: one press, one toggle. */
const OK_ECHO_MS = 300

export interface PlayerHudOptions {
  playing: () => boolean
  error: () => string
  isTrailer: () => boolean
  nextUp: Pick<NextUp, 'visible' | 'phase' | 'userActive' | 'dismiss'>
  exit: () => void
  togglePlay: () => void
  seek: (delta: number, repeating: boolean) => void
  finishSeek: (repeated: boolean) => void
}

/** Owns screen controls and their timers; playback changes are requested through actions. */
export class PlayerHud {
  hudVisible = true
  hudTarget: HudTarget = 'bar'
  flash: 'play' | 'pause' | null = null
  panel: PlayerPanel = null
  pauseScreen = false

  private hudTimer: number | null = null
  private flashTimer: number | null = null
  private pauseTimer: number | null = null
  private lastClickAt = -Infinity
  private lastEnterAt = -Infinity
  private seekHold: { code: number; step: number; at: number } | null = null

  constructor(private readonly options: PlayerHudOptions) {
    makeAutoObservable<this, 'options' | 'hudTimer' | 'flashTimer' | 'pauseTimer' | 'lastClickAt' | 'lastEnterAt' | 'seekHold'>(
      this,
      { options: false, hudTimer: false, flashTimer: false, pauseTimer: false, lastClickAt: false, lastEnterAt: false, seekHold: false },
      { autoBind: true },
    )
    this.show()
  }

  show(ms?: number, target?: HudTarget) {
    if (target) this.hudTarget = target
    else if (!this.hudVisible) this.hudTarget = 'bar'

    this.hudVisible = true
    if (this.hudTimer) clearTimeout(this.hudTimer)

    this.hudTimer = window.setTimeout(this.hide, ms ?? (this.panel ? PANEL_MS : HUD_MS))
  }

  hide() {
    this.hudVisible = false
    this.panel = null
  }

  openPanel(panel: PlayerPanelKind) {
    this.panel = panel
    this.show(PANEL_MS)
  }

  /** Focus returns to the button that opened the panel. */
  closePanel() {
    const panel = this.panel

    if (panel === 'subtitle-settings') {
      this.openPanel('tracks')

      return
    }

    this.panel = null
    this.show(HUD_MS, panel ?? undefined)
  }

  showFlash(flash: 'play' | 'pause') {
    this.flash = flash
    if (this.flashTimer) clearTimeout(this.flashTimer)

    this.flashTimer = window.setTimeout(() => {
      this.flash = null
    }, FLASH_MS)
  }

  onPointerMove() {
    if (this.panel || this.options.error() || this.pauseScreen || this.options.nextUp.visible) return

    this.show()
  }

  onPointerClick() {
    if (this.panel || this.options.error() || this.options.nextUp.visible) return
    if (performance.now() - this.lastEnterAt < OK_ECHO_MS) return

    this.lastClickAt = performance.now()
    this.cancelPauseScreen()
    this.options.togglePlay()
  }

  schedulePauseScreen() {
    if (this.pauseTimer) clearTimeout(this.pauseTimer)

    this.pauseTimer = window.setTimeout(() => {
      if (this.options.playing() || this.panel || this.options.error() || this.options.nextUp.visible || this.options.isTrailer()) return

      this.pauseScreen = true
      this.hide()
    }, PAUSE_SCREEN_MS)
  }

  cancelPauseScreen() {
    if (this.pauseTimer) clearTimeout(this.pauseTimer)

    this.pauseTimer = null
    this.pauseScreen = false
  }

  onKeyUp(event: KeyboardEvent) {
    if (this.seekHold?.code !== event.keyCode) return

    this.options.finishSeek(this.seekHold.step > SEEK_STEP_MIN)
    this.seekHold = null
  }

  private seekKey(event: KeyboardEvent) {
    const code = event.keyCode
    const now = performance.now()
    const hold = event.repeat && this.seekHold?.code === code ? this.seekHold : null

    // Apply the navigation repeat rate only to held keys. Each fresh press gets through immediately.
    if (hold && now - hold.at < KEY_REPEAT_MS) return

    const step = hold ? Math.min(SEEK_STEP_MAX, hold.step + 5) : SEEK_STEP_MIN

    this.seekHold = { code, step, at: now }
    this.options.seek(code === RemoteKey.Right || code === RemoteKey.FastForward ? step : -step, !!hold)
  }

  onKey(event: KeyboardEvent): boolean {
    const back = RemoteService.isBack(event)
    const { nextUp, exit, togglePlay } = this.options

    if (event.keyCode === RemoteKey.Enter) {
      if (performance.now() - this.lastClickAt < OK_ECHO_MS) return true

      this.lastEnterAt = performance.now()
    }

    nextUp.userActive()
    if (!this.options.playing()) this.schedulePauseScreen()
    if (this.pauseScreen) {
      this.pauseScreen = false
      if (back) exit()
      else if (isPlayKey(event.keyCode)) togglePlay()
      else this.show()

      return true
    }
    if (this.options.error()) {
      if (back) {
        exit()

        return true
      }

      return false
    }
    if (this.panel) {
      if (back) {
        this.closePanel()

        return true
      }

      return false
    }
    if (nextUp.visible) {
      if (!back) return false
      if (nextUp.phase === 'credits') nextUp.dismiss()
      else exit()

      return true
    }
    if (back) {
      exit()

      return true
    }

    switch (event.keyCode) {
      case RemoteKey.Enter:
        if (this.hudVisible) return false

        togglePlay()

        return true
      case RemoteKey.Play:
      case RemoteKey.Pause:
      case RemoteKey.PlayPause:
        togglePlay()

        return true
      case RemoteKey.Stop:
        exit()

        return true
      case RemoteKey.Right:
      case RemoteKey.Left:
      case RemoteKey.FastForward:
      case RemoteKey.Rewind: {
        const arrow = event.keyCode === RemoteKey.Right || event.keyCode === RemoteKey.Left

        if (arrow && this.hudVisible && getCurrentFocusKey() !== BAR_FOCUS_KEY) {
          this.show()

          return false
        }

        this.seekKey(event)

        return true
      }

      case RemoteKey.Up:
      case RemoteKey.Down:
        if (this.hudVisible) {
          this.show()

          return false
        }

        this.show(HUD_MS, 'bar')

        return true
      default:
        this.show()

        return false
    }
  }

  dispose() {
    if (this.hudTimer) clearTimeout(this.hudTimer)
    if (this.flashTimer) clearTimeout(this.flashTimer)
    if (this.pauseTimer) clearTimeout(this.pauseTimer)
  }
}

function isPlayKey(code: number) {
  return code === RemoteKey.Enter || code === RemoteKey.Play || code === RemoteKey.Pause || code === RemoteKey.PlayPause
}
