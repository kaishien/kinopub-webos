import { act, createElement, Suspense } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { observer } from 'mobx-react-lite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LayoutViewModel } from '@/app/layout/layout.view-model'
// Integration regression: exercise both screen lifecycles without exposing their VMs as public feature APIs.
// eslint-disable-next-line no-restricted-imports
import { ItemScreenViewModel } from '@/features/item/item-screen.view-model'
import type { Item, Video } from '@/services/api/api.types'
import { RemoteKey } from '@/services/remote/remote.service'
import { ServicesContext } from '@/services/services'
import { useViewModel } from '@/shared/view-model/use-view-model'
import { fakeServices, type FakeServices } from '@/test/fake-services'
import { PlayerScreenViewModel } from './player-screen.view-model'

vi.mock('hls.js', async () => (await import('@/shared/lib/hls-stream/fake-hls')).fakeHlsModule())

const episode: Video = {
  id: 32,
  number: 2,
  snumber: 3,
  title: 'Episode 2',
  thumbnail: '',
  tracks: 1,
  duration: 2400,
  ac3: 0,
  audios: [],
  subtitles: [],
  files: [],
  watched: 0,
  watching: { status: 0, time: 0 },
}
const item: Item = {
  id: 7,
  type: 'serial',
  subtype: '',
  title: 'Serial',
  year: 2020,
  posters: { small: '', medium: '', big: '' },
  seasons: [{ id: 3, number: 3, title: 'Season 3', watching: { status: 0 }, episodes: [episode] }],
}
const params = { itemId: item.id, videoId: episode.id, startTime: 0 }

function back() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', keyCode: RemoteKey.Back, cancelable: true }))
}

describe('player screen lifecycle', () => {
  let root: Root
  let container: HTMLDivElement
  let services: FakeServices

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    services = fakeServices()
    services.api.item.mockResolvedValue(item)
    services.api.similar.mockResolvedValue([])
    services.api.bookmarkFolders.mockResolvedValue([])
    services.api.itemBookmarkFolders.mockResolvedValue([])
    services.queryClient.setQueryData(['item', item.id], item)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('does not register remote handlers or change playback history for abandoned renders', async () => {
    const push = vi.spyOn(services.remote, 'push')
    const start = vi.spyOn(services.playbackProgress, 'start')
    const created: PlayerScreenViewModel[] = []
    const pending = new Promise<void>(() => {})
    const SuspendedPlayer = observer(function SuspendedPlayer() {
      useViewModel((current) => {
        const vm = new PlayerScreenViewModel(current, params)

        created.push(vm)

        return vm
      })
      throw pending
    })

    try {
      await act(async () =>
        root.render(
          createElement(
            ServicesContext.Provider,
            { value: services },
            createElement(Suspense, { fallback: 'Loading' }, createElement(SuspendedPlayer)),
          ),
        ),
      )
      expect(created.length).toBeGreaterThan(0)
      expect(container.textContent).toBe('Loading')
      expect(push).not.toHaveBeenCalled()
      expect(start).not.toHaveBeenCalled()
      expect(services.playbackProgress.lastPlayed(item.id)).toBeUndefined()
    } finally {
      created.forEach((vm) => vm.dispose())
    }
  })

  it('mounts once from a cached item and releases Back to the home screen after leaving the player', async () => {
    const push = vi.spyOn(services.remote, 'push')
    const close = vi.spyOn(window, 'close').mockImplementation(() => {})
    const layout = new LayoutViewModel(services)
    let itemVm: ItemScreenViewModel | undefined
    const created = vi.fn()
    const ItemScreen = observer(function ItemScreen() {
      itemVm = useViewModel((current) => new ItemScreenViewModel(current, item.id))

      return createElement('div', null, itemVm.playLabel)
    })
    const PlayerScreen = observer(function PlayerScreen() {
      const vm = useViewModel((current) => {
        created()

        return new PlayerScreenViewModel(current, params)
      })

      return createElement('div', null, vm.title)
    })
    const router = createMemoryRouter([
      { path: '/', element: createElement('div', null, 'Home') },
      { path: '/item/7', Component: ItemScreen },
      { path: '/item/7/play/32', Component: PlayerScreen },
    ])

    services.router.attach(router)
    try {
      await act(async () =>
        root.render(createElement(ServicesContext.Provider, { value: services }, createElement(RouterProvider, { router }))),
      )
      await act(async () => services.router.navigate('/item/7'))
      expect(container.textContent).toBe('Смотреть S3 E2')
      await act(async () => itemVm!.playEpisode(episode, 3))
      expect(services.router.pathname).toBe('/item/7/play/32')
      expect(container.textContent).toBe('Serial')
      expect(created).toHaveBeenCalledOnce()
      expect(push).toHaveBeenCalledTimes(2)
      expect(services.playbackProgress.lastPlayed(item.id)).toEqual({ videoId: 32, time: 0, completed: false })

      await act(async () => back())
      expect(services.router.pathname).toBe('/item/7')
      expect(container.textContent).toBe('Смотреть S3 E2')
      await act(async () => back())
      expect(services.router.pathname).toBe('/')
      const arrow = new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: RemoteKey.Right, cancelable: true })

      window.dispatchEvent(arrow)
      expect(arrow.defaultPrevented).toBe(false)
      await act(async () => back())
      expect(close).not.toHaveBeenCalled()
      await act(async () => back())
      expect(close).toHaveBeenCalledOnce()
    } finally {
      layout.dispose()
      router.dispose()
    }
  })
})
