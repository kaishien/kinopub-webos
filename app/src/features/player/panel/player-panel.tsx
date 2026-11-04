import { setFocus } from '@noriginmedia/norigin-spatial-navigation'
import { observer } from 'mobx-react-lite'
import { useEffect, useRef } from 'react'
import { FocusGroup, Pressable } from '@/shared/ui/focus'
import { IconSettings } from '@/shared/ui/icons'
import { SheetOption } from '@/shared/ui/sheet'
import type { PlayerScreenViewModel } from '../player-screen.view-model'
import { SubtitleSettings } from './subtitle-settings'
import styles from './player-panel.module.css'

const optionKey = (column: string, index: number) => `PANEL-${column}-${index}`
const SETTINGS_KEY = 'PANEL-subtitle-settings'

/** Track selection and its settings share one panel; only the inner page changes. */
export const PlayerPanel = observer(function PlayerPanel({ vm }: { vm: PlayerScreenViewModel }) {
  const columns = vm.panelColumns
  const first = columns[0]
  const firstActive = Math.max(0, first?.options.findIndex((option) => option.active) ?? 0)
  const previousPanel = useRef(vm.panel)
  const settingsOpen = vm.panel === 'subtitle-settings'

  useEffect(() => {
    const returning = previousPanel.current === 'subtitle-settings' && vm.panel === 'tracks'

    previousPanel.current = vm.panel
    const focus = settingsOpen ? 'PANEL-subtitle-back' : returning ? SETTINGS_KEY : first && optionKey(first.key, firstActive)

    if (!focus) return

    const frame = requestAnimationFrame(() => setFocus(focus))

    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vm.panel])

  return (
    <div className={styles.playerPanel}>
      <FocusGroup key={vm.panel} focusKey="PANEL" className={styles.playerPanelColumns} isFocusBoundary>
        {settingsOpen ? (
          <FocusGroup focusKey="PANEL-subtitle-preferences" className={styles.playerPanelColumn}>
            <h2>Субтитры</h2>
            <div className={styles.playerPanelList}>
              <SubtitleSettings settings={vm.subtitleSettings} onBack={vm.closePanel} />
            </div>
          </FocusGroup>
        ) : (
          columns.map((column) => (
            <FocusGroup key={column.key} focusKey={`PANEL-${column.key}`} className={styles.playerPanelColumn}>
              <div className={styles.heading}>
                <h2>{column.title}</h2>
                {column.key === 'subtitles' && (
                  <Pressable focusKey={SETTINGS_KEY} className={styles.settingsButton} onPress={vm.openSubtitleSettings}>
                    <IconSettings aria-label="Настройки субтитров" />
                  </Pressable>
                )}
              </div>
              <div className={styles.playerPanelList}>
                {column.options.map((option, index) => (
                  <SheetOption key={option.key} focusKey={optionKey(column.key, index)} active={option.active} onPress={option.select}>
                    {option.title}
                  </SheetOption>
                ))}
              </div>
            </FocusGroup>
          ))
        )}
      </FocusGroup>
    </div>
  )
})
