import { observer } from 'mobx-react-lite'
import { useCallback } from 'react'
import { createPortal } from 'react-dom'
import { Sheet, SheetOption } from '@/shared/ui/sheet'
import { TextInput } from '@/shared/ui/text-input'
import { useViewModel } from '@/shared/view-model/use-view-model'
import { ProxySettingsViewModel } from './proxy-settings.view-model'
import styles from './proxy-settings.module.css'

interface ProxySettingsProps {
  onClose: () => void
  returnFocusKey: string
}

export const ProxySettings = observer(function ProxySettings({ onClose, returnFocusKey }: ProxySettingsProps) {
  const vm = useViewModel((services) => new ProxySettingsViewModel(services))
  const closeOrBlur = useCallback(() => {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    else onClose()
  }, [onClose])

  return createPortal(
    <Sheet title="Прокси SOCKS5" onClose={closeOrBlur} focusKey="PROXY" initialFocusKey="PROXY-enabled" returnFocusKey={returnFocusKey}>
      <p className={styles.description}>Для каталога и входа в аккаунт. Видео и изображения загружаются напрямую.</p>
      <SheetOption focusKey="PROXY-enabled" active={vm.enabled} onPress={vm.toggle}>
        {vm.enabled ? 'Включён' : 'Выключен'}
      </SheetOption>
      <div className={styles.field}>
        <div className={styles.label}>Адрес сервера</div>
        <TextInput
          focusKey="PROXY-host"
          label="Адрес сервера"
          placeholder="IP или домен"
          value={vm.host}
          onChange={(v) => vm.set('host', v)}
          revealOnFocus
        />
      </div>
      <div className={styles.field}>
        <div className={styles.label}>Порт</div>
        <TextInput
          focusKey="PROXY-port"
          label="Порт"
          inputMode="numeric"
          value={vm.port}
          onChange={(v) => vm.set('port', v)}
          revealOnFocus
        />
      </div>
      <div className={styles.field}>
        <div className={styles.label}>Логин</div>
        <TextInput
          focusKey="PROXY-username"
          label="Логин прокси"
          placeholder="Если требуется"
          value={vm.username}
          onChange={(v) => vm.set('username', v)}
          revealOnFocus
        />
      </div>
      <div className={styles.field}>
        <div className={styles.label}>Пароль</div>
        <TextInput
          focusKey="PROXY-password"
          label="Пароль прокси"
          type="password"
          placeholder="Если требуется"
          value={vm.password}
          onChange={(v) => vm.set('password', v)}
          revealOnFocus
        />
      </div>
      <SheetOption focusKey="PROXY-check" onPress={() => void vm.check()}>
        {vm.checking ? 'Проверяем соединение…' : 'Проверить соединение'}
      </SheetOption>
      {(vm.message || vm.error) && (
        <p className={vm.error ? styles.error : styles.description} role="status">
          {vm.error || vm.message}
        </p>
      )}
      <SheetOption
        focusKey="PROXY-save"
        onPress={() =>
          void vm.save().then((saved) => {
            if (saved) onClose()
          })
        }
      >
        {vm.saving ? 'Сохраняем…' : 'Сохранить'}
      </SheetOption>
      <SheetOption focusKey="PROXY-close" onPress={onClose}>
        Отмена
      </SheetOption>
    </Sheet>,
    document.body,
  )
})
