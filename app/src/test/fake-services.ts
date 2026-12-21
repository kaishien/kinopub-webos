import { afterEach, vi, type Mock } from 'vitest'
import { observable } from 'mobx'
import { PlaybackProgressService } from '@/services/playback-progress/playback-progress.service'
import type { ApiService } from '@/services/api/api.service'
import { AuthService } from '@/services/auth/auth.service'
import { FocusMemoryService } from '@/services/focus-memory/focus-memory.service'
import type { ImageService } from '@/services/images/image.service'
import type { PeoplePhotosService } from '@/services/people-photos/people-photos.service'
import { createQueryClient } from '@/services/query/query-client'
import { updateItemProgress } from '@/services/query/update-item-progress'
import { RemoteService } from '@/services/remote/remote.service'
import { RouterService } from '@/services/router/router.service'
import type { Services } from '@/services/services'
import { SettingsService } from '@/services/settings/settings.service'
import { StorageService } from '@/services/storage/storage.service'
import { TrackMemoryService } from '@/services/track-memory/track-memory.service'
import { UiService } from '@/services/ui/ui.service'
import { VideoPreload } from '@/services/video-preload/video-preload'

type Fn = (...args: never[]) => unknown
/** Every ApiService method as a vi.fn; set return values per test with `mockResolvedValue`. */
export type FakeApi = { [K in keyof ApiService]: ApiService[K] extends Fn ? Mock<ApiService[K]> : ApiService[K] }

const API_METHODS = [
  'setToken',
  'setPreferredHost',
  'setProxy',
  'checkProxy',
  'request',
  'requestDeviceCode',
  'pollDeviceToken',
  'refreshToken',
  'notifyDevice',
  'device',
  'saveDeviceSettings',
  'user',
  'genres',
  'countries',
  'fresh',
  'shelf',
  'item',
  'similar',
  'search',
  'byPerson',
  'watchingSerials',
  'watchingMovies',
  'markTime',
  'toggleWatched',
  'toggleWatchlist',
  'history',
  'clearHistory',
  'bookmarkFolders',
  'bookmarkFolderItems',
  'itemBookmarkFolders',
  'toggleBookmark',
  'createBookmarkFolder',
  'removeBookmarkFolder',
  'collections',
  'collectionItems',
  'tvChannels',
  'items',
] as const

export function fakeApi(): FakeApi {
  const api = { onUnauthorized: null, currentHost: 'https://api.test' } as Record<string, unknown>

  for (const name of API_METHODS) api[name] = vi.fn(() => Promise.resolve(undefined))

  return api as unknown as FakeApi
}

/** Assignable to `Services`; `api` methods are also mocks, so `services.api.item.mockResolvedValue(...)` type-checks. */
export type FakeServices = Services & { api: ApiService & FakeApi }

const remotes: RemoteService[] = []
const progressServices: PlaybackProgressService[] = []

/** Register alongside the fixtures so setup doesn't import hls.js before a test can mock it. */
afterEach(() => {
  remotes.splice(0).forEach((remote) => remote.dispose())
  progressServices.splice(0).forEach((progress) => progress.dispose())
})

/**
 * Real storage, settings, auth, ui, focus and track memory on top of a fake API; router is unattached,
 * so `navigate`/`replace` are no-ops (spy with vi.spyOn, enabled by safeDescriptors off in setup). Images and photos are stubs.
 */
export function fakeServices(overrides: Partial<Services> = {}): FakeServices {
  const storage = new StorageService()
  const api = fakeApi()
  const real = api as unknown as ApiService
  const settings = new SettingsService(storage, real)
  const trackMemory = new TrackMemoryService(storage)
  const images = { resized: vi.fn((url: string) => Promise.resolve(url)), prefetch: vi.fn() } as unknown as ImageService
  const peoplePhotos = { byImdb: vi.fn(() => Promise.resolve([])) } as unknown as PeoplePhotosService
  const remote = new RemoteService()
  const queryClient = createQueryClient()

  const playbackProgress = new PlaybackProgressService(
    storage,
    real,
    observable({
      status: 'ready' as const,
      user: { username: 'test', reg_date: 0, subscription: { active: true, end_time: 0, days: 0 }, profile: { name: null, avatar: '' } },
    }),
    (itemId, videoId, time) => updateItemProgress(queryClient, itemId, videoId, time),
  )

  remotes.push(remote)
  progressServices.push(playbackProgress)

  return {
    storage,
    api,
    queryClient,
    settings,
    auth: new AuthService(storage, real),
    router: new RouterService(),
    remote,
    ui: new UiService(),
    itemPrefetch: { dispose: vi.fn() },
    focusMemory: new FocusMemoryService(),
    images,
    peoplePhotos,
    trackMemory,
    videoPreload: new VideoPreload(() => null, trackMemory),
    playbackProgress,
    ...overrides,
  } as unknown as FakeServices
}

/** Resolves once pending promises and MobX reactions have settled; works under fake timers too. */
export const flush = () =>
  vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0).then(() => {}) : new Promise<void>((resolve) => setTimeout(resolve, 0))
