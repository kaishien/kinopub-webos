import { observer } from 'mobx-react-lite'
import { formatClock } from '@/shared/lib/format'
import { Pressable } from '@/shared/ui/focus'
import type { PlayerScreenViewModel } from '../player-screen.view-model'
import styles from './progress-bar.module.css'

interface ProgressBarProps {
  vm: PlayerScreenViewModel
  focusKey: string
}

export const ProgressBar = observer(function ProgressBar({ vm, focusKey }: ProgressBarProps) {
  const { progress, shownTime, remaining } = vm.timeline

  return (
    <Pressable focusKey={focusKey} className={styles.progress} onPress={vm.togglePlay} onArrow={vm.onBarArrow}>
      <div
        className={styles.bar}
        onClick={(event) => {
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()

          vm.seekToFraction((event.clientX - rect.left) / rect.width)
        }}
      >
        <div className={styles.barFill} style={{ width: `${progress}%` }} />
        <div className={styles.barKnob} style={{ left: `${progress}%` }}>
          <span className={styles.barTip}>{formatClock(shownTime)}</span>
        </div>
      </div>
      <span className={styles.remaining}>{formatClock(remaining)}</span>
    </Pressable>
  )
})
