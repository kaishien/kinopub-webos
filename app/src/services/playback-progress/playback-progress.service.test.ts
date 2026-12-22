import { observable } from 'mobx'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiService } from '@/services/api/api.service'
import type { User, Video } from '@/services/api/api.types'
import type { AuthStatus } from '@/services/auth/auth.service'
import { StorageService } from '@/services/storage/storage.service'
import { PlaybackProgressService } from './playback-progress.service'

const user = (username = 'alice') => ({ username }) as User
const video = (id = 10) => ({ id, number: 2, watched: 0, watching: { time: 90 } }) as Video
const services: PlaybackProgressService[] = []

function setup(options: { username?: string | null; status?: AuthStatus; storage?: StorageService } = {}) {
  const storage = options.storage ?? new StorageService()
  const api = { markTime: vi.fn<ApiService['markTime']>(() => Promise.resolve(undefined)), user: vi.fn(() => Promise.resolve(user())) }
  const auth = observable({ status: options.status ?? 'ready', user: options.username === null ? null : user(options.username) })
  const onSynced = vi.fn()
  const progress = new PlaybackProgressService(storage, api, auth, onSynced)

  services.push(progress)

  return { storage, api, auth, progress, onSynced }
}

async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

afterEach(() => {
  services.splice(0).forEach((service) => service.dispose())
  vi.restoreAllMocks()
})

describe('PlaybackProgressService', () => {
  it('migrates the last queued episode when no explicit playback history exists yet', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const storage = new StorageService()

    storage.set('playback-progress', [
      { account: 'alice', itemId: 1, videoId: 10, videoNumber: 1, time: 100 },
      { account: 'alice', itemId: 1, videoId: 32, videoNumber: 2, season: 3, time: 200 },
    ])
    expect(setup({ storage }).progress.lastPlayed(1)).toEqual({ videoId: 32, time: 200, completed: false })
  })

  it('ignores a legacy first-frame save for the same episode without overriding an intentional restart', () => {
    const storage = new StorageService()

    storage.set('playback-progress-recent', [
      { account: 'alice', itemId: 1, videoId: 10, videoNumber: 2, time: 0.050999, completed: false },
    ])
    const { progress } = setup({ storage })

    expect(progress.resume(1, video(), 1503)).toBe(1503)
    progress.start(1, video(), 0)
    expect(progress.resume(1, video(), 1503)).toBe(0)
  })

  it('remembers the selected episode and actual position after acknowledgement and recreation', async () => {
    const { progress, storage } = setup()

    progress.start(1, video(32), 0, 3)
    progress.record(1, video(32), 420, 3)
    await progress.flush()
    expect(storage.get('playback-progress', [])).toEqual([])
    progress.dispose()
    const next = setup({ storage })

    expect(next.progress.lastPlayed(1)).toEqual({ videoId: 32, time: 420, completed: false })
    expect(next.api.markTime).not.toHaveBeenCalled()
  })

  it('does not let the previous player save or complete over the newly selected episode', async () => {
    const { progress, storage } = setup()

    progress.start(1, video(10), 100)
    progress.start(1, video(20), 0)
    progress.record(1, video(10), 120)
    progress.complete(1, 10)
    await progress.flush()
    expect(progress.lastPlayed(1)).toEqual({ videoId: 20, time: 0, completed: false })
    progress.dispose()
    expect(setup({ storage }).progress.lastPlayed(1)).toEqual({ videoId: 20, time: 0, completed: false })
  })

  it('restores frequent unsent updates without allowing an older pending position to undo a fresh start', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { progress, storage } = setup()

    progress.start(1, video(), 0)
    progress.record(1, video(), 7, undefined, false)
    progress.dispose()
    const second = setup({ storage })

    expect(second.progress.lastPlayed(1)).toEqual({ videoId: 10, time: 7, completed: false })
    second.progress.start(1, video(), 0)
    second.progress.dispose()
    expect(setup({ storage }).progress.lastPlayed(1)).toEqual({ videoId: 10, time: 0, completed: false })
  })

  it('uses the same fresh start and durable time for episode cards and the continue button', async () => {
    const { progress } = setup()

    progress.record(1, video(), 420, undefined, false)
    progress.start(1, video(), 0)
    expect(progress.resume(1, video())).toBe(0)
    await progress.flush()
    expect(progress.resume(1, video())).toBe(0)
    progress.record(1, video(), 25)
    await progress.flush()
    expect(progress.resume(1, { ...video(), watched: 1 })).toBe(25)
    progress.complete(1, 10)
    expect(progress.resume(1, video())).toBe(0)
  })

  it('persists completion and resets it when explicitly replaying even a short position', () => {
    const { progress, storage } = setup()

    progress.start(1, video(), 3)
    progress.complete(1, 10)
    progress.dispose()
    const next = setup({ storage })

    expect(next.progress.lastPlayed(1)).toEqual({ videoId: 10, time: 3, completed: true })
    next.progress.start(1, video(), 0)
    expect(next.progress.lastPlayed(1)).toEqual({ videoId: 10, time: 0, completed: false })
  })

  it('isolates the last played episode by account and clears only the requested account item', async () => {
    const { progress, auth } = setup()

    progress.start(1, video(10), 10)
    progress.start(2, video(11), 11)
    auth.user = user('bob')
    expect(progress.lastPlayed(1)).toBeUndefined()
    progress.start(1, video(20), 20)
    auth.user = user('alice')
    await progress.discard(1, () => Promise.resolve())
    expect(progress.lastPlayed(1)).toBeUndefined()
    expect(progress.lastPlayed(2)).toEqual({ videoId: 11, time: 11, completed: false })
    auth.user = user('bob')
    expect(progress.lastPlayed(1)).toEqual({ videoId: 20, time: 20, completed: false })
  })

  it('retains the selected episode when clearing history fails', async () => {
    const { progress, storage } = setup()

    progress.start(1, video(), 30)
    await expect(progress.discard(1, () => Promise.reject(new Error('offline')))).rejects.toThrow('offline')
    progress.dispose()
    expect(setup({ storage }).progress.lastPlayed(1)).toEqual({ videoId: 10, time: 30, completed: false })
  })

  it('bounds persisted recent items and ignores malformed recent records', () => {
    const { progress, storage } = setup()

    for (let itemId = 1; itemId <= 201; itemId++) progress.start(itemId, video(), 0)
    expect(progress.lastPlayed(1)).toBeUndefined()
    expect(storage.get<unknown[]>('playback-progress-recent', [])).toHaveLength(200)
    progress.dispose()
    storage.set('playback-progress-recent', [{ account: 'alice', itemId: 1, videoId: 10, videoNumber: 2, time: 10, completed: 'yes' }])
    expect(setup({ storage }).progress.lastPlayed(1)).toBeUndefined()
  })

  it('persists the latest position before sending it and removes it only after acknowledgement', async () => {
    const { storage, api, progress } = setup()
    let done!: () => void

    api.markTime.mockImplementation(
      () =>
        new Promise((resolve) => {
          done = () => resolve(undefined)
        }),
    )
    progress.record(1, video(), 123, 3)

    expect(storage.get<Array<{ time: number }>>('playback-progress', [])[0].time).toBe(123)
    expect(api.markTime).toHaveBeenCalledWith(1, 123, 2, 3, expect.any(AbortSignal))
    expect(progress.resume(1, video())).toBe(123)
    done()
    await settle()
    expect(storage.get('playback-progress', [])).toEqual([])
    expect(progress.resume(1, video())).toBe(123)
  })

  it('retains failed positions across reload and synchronizes on reconnect', async () => {
    const { storage, api, progress } = setup()

    api.markTime.mockRejectedValue(new Error('offline'))
    progress.record(1, video(), 180, 1)
    await settle()
    expect(progress.resume(1, video())).toBe(180)
    progress.dispose()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const next = setup({ storage })

    expect(next.progress.resume(1, video())).toBe(180)
    expect(next.api.markTime).not.toHaveBeenCalled()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(next.api.markTime).toHaveBeenCalledWith(1, 180, 2, 1, expect.any(AbortSignal))
    expect(next.progress.resume(1, video())).toBe(180)
  })

  it('keeps newer unsent progress when an older in-flight request succeeds', async () => {
    const { api, progress, onSynced } = setup()
    let done!: () => void

    api.markTime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = () => resolve(undefined)
        }),
    )
    progress.record(1, video(), 120)
    progress.record(1, video(), 160, undefined, false)
    done()
    await settle()
    expect(progress.resume(1, video())).toBe(160)
    expect(api.markTime).toHaveBeenCalledTimes(1)
    expect(onSynced).not.toHaveBeenCalled()
    await progress.flush()
    expect(api.markTime).toHaveBeenLastCalledWith(1, 160, 2, undefined, expect.any(AbortSignal))
    expect(onSynced).toHaveBeenCalledWith(1, 10, 160)
    expect(progress.resume(1, video())).toBe(160)
  })

  it('serializes requests and coalesces forced saves to the latest value', async () => {
    const { api, progress } = setup()
    let done!: () => void

    api.markTime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = () => resolve(undefined)
        }),
    )
    progress.record(1, video(), 120)
    progress.record(1, video(), 130)
    progress.record(1, video(), 150)
    expect(api.markTime).toHaveBeenCalledTimes(1)
    done()
    await settle()
    expect(api.markTime.mock.calls.map((args) => args[1])).toEqual([120, 150])
  })

  it('makes one follow-up for an explicit in-flight flush, then stops if the network stays down', async () => {
    const { api, progress } = setup()

    api.markTime.mockRejectedValue(new Error('offline'))
    progress.record(1, video(), 120)
    progress.record(1, video(), 140)
    await settle()
    expect(api.markTime).toHaveBeenCalledTimes(2)
    expect(progress.resume(1, video())).toBe(140)
  })

  it('uses the last known identity offline, but verifies credentials before replaying', async () => {
    const storage = new StorageService()

    storage.set('playback-progress-account', 'alice')
    storage.set('tokens', { access: 'cached' })
    const { api, progress } = setup({ storage, username: null })

    api.user.mockRejectedValueOnce(new Error('offline'))
    progress.record(1, video(), 200)
    await settle()
    expect(progress.resume(1, video())).toBe(200)
    expect(api.markTime).not.toHaveBeenCalled()
    await progress.flush()
    expect(api.user).toHaveBeenCalledTimes(2)
    expect(api.markTime).toHaveBeenCalledWith(1, 200, 2, undefined, expect.any(AbortSignal))
  })

  it('never replays one account progress under another account credentials', async () => {
    const { api, auth, progress } = setup()

    progress.record(1, video(), 120, undefined, false)
    auth.status = 'pairing'
    auth.user = null
    progress.record(1, video(), 180)
    expect(progress.resume(1, video())).toBe(90)
    auth.user = user('bob')
    auth.status = 'ready'
    await settle()
    expect(api.markTime).not.toHaveBeenCalled()
    expect(progress.resume(1, video())).toBe(90)
    auth.user = user('alice')
    await settle()
    expect(api.markTime).toHaveBeenCalledWith(1, 120, 2, undefined, expect.any(AbortSignal))
  })

  it('does not replay cached identity data when online verification finds a different user', async () => {
    const first = setup()

    first.progress.record(1, video(), 120, undefined, false)
    first.progress.dispose()
    first.storage.set('tokens', { access: 'different-session' })
    const api = { markTime: vi.fn(() => Promise.resolve()), user: vi.fn(() => Promise.resolve(user('bob'))) }
    const auth = observable({ status: 'ready' as AuthStatus, user: null as User | null })
    const next = new PlaybackProgressService(first.storage, api, auth)

    services.push(next)
    await settle()
    expect(api.markTime).not.toHaveBeenCalled()
    expect(next.resume(1, video())).toBe(90)
  })

  it('ignores a late identity verification after logout', async () => {
    const { storage, api, auth, progress } = setup({ username: null })

    storage.set('tokens', { access: 'cached' })
    storage.set('playback-progress-account', 'alice')
    progress.dispose()
    let resolve!: (value: User) => void

    api.user.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    const next = new PlaybackProgressService(storage, api, auth)

    services.push(next)
    next.record(1, video(), 140)
    auth.status = 'pairing'
    resolve(user())
    await settle()
    expect(api.markTime).not.toHaveBeenCalled()
    expect(storage.get('playback-progress-account', null)).toBeNull()
  })

  it('stores at most 200 latest video positions and validates loaded records', () => {
    const { storage, progress } = setup()

    for (let id = 1; id <= 205; id++) progress.record(1, video(id), id, undefined, false)
    const pending = storage.get<Array<{ videoId: number }>>('playback-progress', [])

    expect(pending).toHaveLength(200)
    expect(pending[0].videoId).toBe(6)
    progress.record(1, video(205), Number.NaN, undefined, false)
    expect(progress.resume(1, video(205))).toBe(205)
  })

  it('preserves a pending rewind to zero and supports caller-specific resume fallback', () => {
    const { progress } = setup()

    progress.record(1, video(), 0, undefined, false)
    expect(progress.resume(1, video(), 90)).toBe(0)
    expect(progress.resume(1, video(11), 50)).toBe(50)
    expect(progress.resume(1, { ...video(), watched: 1 })).toBe(0)
  })

  it('stops reconnect attempts after disposal', async () => {
    const { api, progress } = setup()

    progress.record(1, video(), 120, undefined, false)
    progress.dispose()
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(api.markTime).not.toHaveBeenCalled()
  })

  it('aborts old account requests and ignores late acknowledgements after logout', async () => {
    const { api, auth, progress, storage, onSynced } = setup()
    let done!: () => void

    api.markTime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = () => resolve(undefined)
        }),
    )
    progress.record(1, video(), 140)
    const signal = api.markTime.mock.calls[0][4]!

    auth.status = 'pairing'
    expect(signal.aborted).toBe(true)
    done()
    await settle()
    expect(onSynced).not.toHaveBeenCalled()
    expect(storage.get('playback-progress', [])).toHaveLength(1)
  })

  it('aborts an active request when the service is disposed', () => {
    const { api, progress } = setup()

    api.markTime.mockImplementationOnce(() => new Promise(() => {}))
    progress.record(1, video(), 120)
    const signal = api.markTime.mock.calls[0][4]!

    progress.dispose()
    expect(signal.aborted).toBe(true)
  })

  it('drops malformed persisted records before any API call', async () => {
    const storage = new StorageService()

    storage.set('playback-progress', [null, { account: 'alice', itemId: 1, videoId: 10, videoNumber: 2, time: 'wrong' }])
    const { api } = setup({ storage })

    await settle()
    expect(api.markTime).not.toHaveBeenCalled()
  })

  it('flushes the newly authenticated account after the previous account request aborts', async () => {
    const storage = new StorageService()

    storage.set('playback-progress', [
      { account: 'alice', itemId: 1, videoId: 10, videoNumber: 2, time: 100 },
      { account: 'bob', itemId: 1, videoId: 10, videoNumber: 2, time: 200 },
    ])
    const api = { markTime: vi.fn<ApiService['markTime']>(() => Promise.resolve()), user: vi.fn(() => Promise.resolve(user())) }

    api.markTime.mockImplementationOnce(
      (_item, _time, _video, _season, signal) =>
        new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))),
    )
    const auth = observable({ status: 'ready' as AuthStatus, user: user() })
    const progress = new PlaybackProgressService(storage, api, auth)

    services.push(progress)
    auth.user = user('bob')
    await settle()

    expect(api.markTime.mock.calls.map((args) => args[1])).toEqual([100, 200])
    expect(storage.get<Array<{ account: string }>>('playback-progress', []).map((record) => record.account)).toEqual(['alice'])
  })

  it('waits for the active save before clearing history and prevents late cache updates or replay', async () => {
    const { api, progress, storage, onSynced } = setup()
    let finishSave!: () => void

    api.markTime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = () => resolve(undefined)
        }),
    )
    progress.record(1, video(), 880)
    let finishClear!: () => void
    const clear = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishClear = resolve
        }),
    )
    const clearing = progress.discard(1, clear)

    await settle()
    expect(clear).not.toHaveBeenCalled()
    finishSave()
    await settle()
    expect(clear).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(onSynced).not.toHaveBeenCalled()
    await progress.flush()
    expect(api.markTime).toHaveBeenCalledTimes(1)
    finishClear()
    await clearing
    expect(storage.get('playback-progress', [])).toEqual([])
    await progress.flush()
    expect(api.markTime).toHaveBeenCalledTimes(1)
  })

  it('retains pending progress when clearing history fails', async () => {
    const { api, progress } = setup()

    progress.record(1, video(), 880, undefined, false)
    await expect(progress.discard(1, () => Promise.reject(new Error('offline')))).rejects.toThrow('offline')
    expect(progress.resume(1, video())).toBe(880)
    expect(api.markTime).not.toHaveBeenCalled()
    await progress.flush()
    expect(api.markTime).toHaveBeenCalledWith(1, 880, 2, undefined, expect.any(AbortSignal))
  })

  it('discards only the current account and requested item', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { auth, progress, storage } = setup()

    progress.record(1, video(), 100, undefined, false)
    progress.record(2, video(), 150, undefined, false)
    auth.user = user('bob')
    progress.record(1, video(), 200, undefined, false)
    auth.user = user('alice')
    await progress.discard(1, () => Promise.resolve())

    expect(
      storage.get<Array<{ account: string; itemId: number }>>('playback-progress', []).map(({ account, itemId }) => [account, itemId]),
    ).toEqual([
      ['alice', 2],
      ['bob', 1],
    ])
  })

  it('does not issue a delayed clear under a different account', async () => {
    const { api, auth, progress } = setup()
    let finishSave!: () => void

    api.markTime.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = () => resolve(undefined)
        }),
    )
    progress.record(1, video(), 100)
    const clear = vi.fn(() => Promise.resolve())
    const clearing = progress.discard(1, clear)
    const rejected = expect(clearing).rejects.toMatchObject({ name: 'AbortError' })

    auth.user = user('bob')
    finishSave()
    await rejected
    expect(clear).not.toHaveBeenCalled()
  })
})
