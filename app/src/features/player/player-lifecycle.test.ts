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
import { FakeErrorTypes, FakeHls } from '@/shared/lib/hls-stream/fake-hls'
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

  describe('item video preload', () => {
    const url = 'https://cdn.test/32.m3u8'
    const video = {
      ...episode,
      files: [{ quality: '1080p', url: { hls4: url } }],
      watching: { status: 1, time: 120 },
    } as Video
    let card: ItemScreenViewModel
    let el: HTMLVideoElement

    beforeEach(() => {
      vi.useFakeTimers()
      FakeHls.reset()
      el = document.createElement('video')
      Object.defineProperty(el, 'textTracks', { value: new EventTarget() })
      services.queryClient.setQueryData(['item', item.id], {
        ...item,
        seasons: [{ ...item.seasons![0], episodes: [video, { ...video, id: 33, number: 3 }] }],
      })
      card = new ItemScreenViewModel(services, item.id)
    })

    afterEach(() => card.dispose())

    it('does not start a stream for an uncommitted card, a quick visit or a direct file', () => {
      vi.advanceTimersByTime(1000)
      card.mount()
      vi.advanceTimersByTime(500)
      services.settings.set('stream', 'http')
      vi.advanceTimersByTime(1000)
      services.settings.set('stream', 'hls4')
      card.dispose()
      vi.advanceTimersByTime(1000)
      expect(FakeHls.instances).toHaveLength(0)
    })

    it('drops the suspended preload and prepares fresh links on return', async () => {
      const fresh = { ...video, files: [{ ...video.files[0], url: { ...video.files[0].url, hls4: url + '?new' } }] }

      services.api.item.mockResolvedValue({ ...item, seasons: [{ ...item.seasons![0], episodes: [fresh] }] })
      card.mount()
      vi.advanceTimersByTime(1000)
      const pending = FakeHls.last
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)

      document.dispatchEvent(new Event('visibilitychange'))
      expect(pending.destroy).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(60000)
      expect(FakeHls.instances).toHaveLength(1)
      hidden.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(1000)
      expect(services.api.item).toHaveBeenCalledOnce()
      expect(FakeHls.instances).toHaveLength(2)
      expect(FakeHls.last.loadSource).toHaveBeenCalledWith(url + '?new')
    })

    it.each([false, true])('hands off the same detached stream (manifest ready: %s)', (ready) => {
      services.trackMemory.rememberAudio(item.id, 'Original')
      services.trackMemory.rememberSubtitle(item.id, 'eng')
      card.mount()
      vi.advanceTimersByTime(1000)
      const hls = FakeHls.last

      expect(hls.config).toMatchObject({ startFragPrefetch: true, progressive: true, startLevel: -1, startPosition: 120 })
      expect(hls.loadSource).toHaveBeenCalledWith(url)
      expect(hls.attachMedia).not.toHaveBeenCalled()
      expect(services.playbackProgress.lastPlayed(item.id)).toBeUndefined()
      expect(services.api.markTime).not.toHaveBeenCalled()
      if (ready) {
        hls.parseManifest([480, 1080])
        hls.updateAudioTracks([
          { id: 0, name: 'Dub' },
          { id: 1, name: '2. Original' },
        ])
        hls.updateSubtitleTracks([{ id: 0, lang: 'eng' }])
        expect(hls.audioTrack).toBe(1)
      }

      card.play(card.next!)
      const player = new PlayerScreenViewModel(services, { ...params, startTime: 120 })

      player.attach(el)
      card.dispose()
      expect(FakeHls.instances).toHaveLength(1)
      expect(hls.attachMedia).toHaveBeenCalledWith(el)
      expect(hls.loadSource).toHaveBeenCalledOnce()
      expect(hls.destroy).not.toHaveBeenCalled()
      if (ready) expect(hls.subtitleTrack).toBe(0)

      player.dispose()
      expect(hls.destroy).toHaveBeenCalledOnce()
    })

    it.each([{ startTime: 0 }, { videoId: 33 }, { quality: 'max' as const }, { trailerUrl: 'trailer.mp4' }])(
      'discards the preload when launching %o',
      (change) => {
        card.mount()
        vi.advanceTimersByTime(1000)
        const hls = FakeHls.last
        const player = new PlayerScreenViewModel(services, { ...params, startTime: 120, ...change })

        player.attach(el)
        card.dispose()
        expect(hls.destroy).toHaveBeenCalledOnce()
        expect(hls.attachMedia).not.toHaveBeenCalled()
        if ('trailerUrl' in change) expect(FakeHls.instances).toHaveLength(1)
        else expect(FakeHls.last.config.startFragPrefetch).toBe(false)

        player.dispose()
      },
    )

    it('cancels a stale link, delays its replacement and stops the detached loader on exit', () => {
      card.mount()
      vi.advanceTimersByTime(1000)
      const first = FakeHls.last
      const fresh = structuredClone(card.data!)

      fresh.seasons![0].episodes[0].files[0].url.hls4 = url + '?new'
      services.queryClient.setQueryData(['item', item.id], fresh)
      expect(first.destroy).toHaveBeenCalledOnce()
      expect(FakeHls.instances).toHaveLength(1)
      vi.advanceTimersByTime(1000)
      expect(FakeHls.last.loadSource).toHaveBeenCalledWith(url + '?new')
      card.dispose()
      expect(FakeHls.last.destroy).toHaveBeenCalledOnce()
    })

    it('does not retry or report a failed background request as a playback error', () => {
      card.mount()
      vi.advanceTimersByTime(1000)
      const failed = FakeHls.last

      failed.fatal(FakeErrorTypes.NETWORK_ERROR)
      expect(failed.destroy).toHaveBeenCalledOnce()
      expect(failed.startLoad).not.toHaveBeenCalled()
      const player = new PlayerScreenViewModel(services, { ...params, startTime: 120 })

      player.attach(el)
      expect(FakeHls.last).not.toBe(failed)
      expect(player.error).toBe('')
      player.dispose()
    })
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
