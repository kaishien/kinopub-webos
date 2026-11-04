import { observer } from 'mobx-react-lite'
import { SheetOption } from '@/shared/ui/sheet'
import type { SubtitlePreferences } from '../tracks/subtitle-preferences'

/** The same list rows as track selection; horizontal keys adjust the value without leaving its row. */
export const SubtitleSettings = observer(function SubtitleSettings({
  settings,
  onBack,
}: {
  settings: SubtitlePreferences
  onBack: () => void
}) {
  return (
    <>
      <SheetOption focusKey="PANEL-subtitle-back" onPress={onBack}>
        ← Назад
      </SheetOption>
      <SheetOption
        focusKey="PANEL-subtitle-size"
        onPress={() => settings.stepSize(1)}
        onArrow={(direction) => {
          if (direction !== 'left' && direction !== 'right') return true

          settings.stepSize(direction === 'left' ? -1 : 1)

          return false
        }}
      >
        Размер: ‹ {settings.sizeLabel} ›
      </SheetOption>
      <SheetOption focusKey="PANEL-subtitle-background" onPress={settings.toggleBackground}>
        Фон: {settings.background ? 'Вкл' : 'Выкл'}
      </SheetOption>
      <SheetOption
        focusKey="PANEL-subtitle-delay"
        onPress={() => settings.changeDelay(0.5)}
        onArrow={(direction) => {
          if (direction !== 'left' && direction !== 'right') return true

          settings.changeDelay(direction === 'left' ? -0.5 : 0.5)

          return false
        }}
      >
        Задержка: ‹ {settings.delayLabel} ›
      </SheetOption>
      <SheetOption focusKey="PANEL-subtitle-reset" onPress={settings.resetDelay}>
        Сбросить задержку
      </SheetOption>
    </>
  )
})
