import { setFocus } from '@noriginmedia/norigin-spatial-navigation'
import { splitTitle } from '@/shared/lib/format'
import { Sheet, SheetOption } from '@/shared/ui/sheet'
import { observer } from 'mobx-react-lite'
import { ItemsRow } from '@/shared/ui/items-row'
import { Page } from '@/shared/ui/page'
import { useViewModel } from '@/shared/view-model/use-view-model'
import { CONTINUE_SHELF_KEY, HomeScreenViewModel } from './home-screen.view-model'
import { Spinner } from '@/shared/ui/spinner'
import { Status } from '@/shared/ui/status'

export const HomeScreen = observer(function HomeScreen() {
  const vm = useViewModel((services) => new HomeScreenViewModel(services))

  const closeMenu = (hide: boolean) => {
    const focus = vm.closeContinueMenu(hide)

    if (focus) requestAnimationFrame(() => setFocus(focus))
  }

  if (vm.isLoading) {
    return (
      // Own key: otherwise React reuses this screen for home, which then stays without its info block.
      <Page key="loading" focusKey="PAGE-home">
        <Spinner centered={1080} />
      </Page>
    )
  }

  if (vm.error) {
    return (
      <Page key="error" focusKey="PAGE-home" initialFocusKey="HOME-retry">
        <Status title="Каталог не загрузился" error={vm.error} onRetry={vm.retry} retryFocusKey="HOME-retry" />
      </Page>
    )
  }

  return (
    <>
      <Page hero focusKey="PAGE-home" initialFocusKey={vm.firstShelfFocusKey}>
        {vm.visibleShelves.map((shelf) => (
          <ItemsRow
            key={shelf.key}
            focusKey={`ROW-${shelf.key}`}
            title={shelf.title}
            items={shelf.query.data ?? []}
            moreLink={shelf.moreLink}
            ranked={shelf.ranked}
            onPress={shelf.key === CONTINUE_SHELF_KEY ? vm.continueWatching : undefined}
            onLongPress={shelf.key === CONTINUE_SHELF_KEY ? vm.openContinueMenu : undefined}
            progressOf={shelf.key === CONTINUE_SHELF_KEY ? vm.continueProgress : undefined}
            subtitleOf={shelf.key === CONTINUE_SHELF_KEY ? vm.continueSubtitle : undefined}
          />
        ))}
      </Page>
      {vm.continueMenu && (
        <Sheet title={splitTitle(vm.continueMenu.title).ru} onClose={() => closeMenu(false)} initialFocusKey="HOME-hide">
          <SheetOption focusKey="HOME-hide" onPress={() => closeMenu(true)}>
            Убрать из продолжения
          </SheetOption>
          <SheetOption onPress={() => closeMenu(false)}>Отмена</SheetOption>
        </Sheet>
      )}
    </>
  )
})
