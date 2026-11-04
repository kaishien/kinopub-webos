import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HlsConfig, LoaderCallbacks, LoaderConfiguration, PlaylistLoaderContext } from 'hls.js'
import { createPlaylistLoader, type PlaylistRequest } from './playlist-loader'

const context = { url: 'https://api.teleos.club/manifest/hls4/signed/master.m3u8', responseType: 'text' } as PlaylistLoaderContext
const config = { loadPolicy: { maxTimeToFirstByteMs: 1000, maxLoadTimeMs: 2000 } } as LoaderConfiguration

function setup(request: PlaylistRequest) {
  const direct = {
    stats: { aborted: false, loaded: 0, total: 0, loading: { start: 0, first: 0, end: 0 } },
    load: vi.fn(),
    abort: vi.fn(),
    destroy: vi.fn(),
    getCacheAge: () => 12,
  }
  const Loader = createPlaylistLoader(request)
  const loader = new Loader({
    loader: function DirectLoader() {
      return direct
    },
  } as unknown as HlsConfig)
  const callbacks = {
    onSuccess: vi.fn(),
    onError: vi.fn(),
    onTimeout: vi.fn(),
    onAbort: vi.fn(),
  } satisfies LoaderCallbacks<PlaylistLoaderContext>

  return { loader, direct, callbacks }
}

async function flush() {
  await Promise.resolve()
  await Promise.resolve()
}

afterEach(() => vi.useRealTimers())

describe('playlist proxy loader', () => {
  it('preserves the signed source URL for resolving relative playlists and segments', async () => {
    const { loader, direct, callbacks } = setup(() => Promise.resolve({ status: 200, body: '#EXTM3U\nvideo/index.m3u8' }))

    loader.load(context, config, callbacks)
    await flush()
    expect(callbacks.onSuccess).toHaveBeenCalledWith(
      { url: context.url, data: '#EXTM3U\nvideo/index.m3u8', code: 200 },
      loader.stats,
      context,
      null,
    )
    expect(loader.stats.loaded).toBeGreaterThan(0)
    expect(direct.load).not.toHaveBeenCalled()
    expect(loader.getCacheAge()).toBeNull()
    loader.destroy()
  })
  it('delegates CDN playlists and disabled proxy to the normal loader', () => {
    const { loader, direct, callbacks } = setup(() => null)

    loader.load(context, config, callbacks)
    expect(direct.load).toHaveBeenCalledWith(context, config, callbacks)
    expect(loader.getCacheAge()).toBe(12)
    loader.abort()
    expect(direct.abort).toHaveBeenCalledOnce()
    loader.destroy()
    expect(direct.destroy).toHaveBeenCalledOnce()
  })
  it.each([403, 503])('reports HTTP %s without direct fallback', async (status) => {
    const { loader, direct, callbacks } = setup(() => Promise.resolve({ status, body: 'error' }))

    loader.load(context, config, callbacks)
    await flush()
    expect(callbacks.onError).toHaveBeenCalledWith({ code: status, text: `HTTP ${status}` }, context, null, loader.stats)
    expect(callbacks.onSuccess).not.toHaveBeenCalled()
    expect(direct.load).not.toHaveBeenCalled()
    loader.destroy()
  })
  it('does not expose raw transport errors in hls diagnostics', async () => {
    const { loader, callbacks } = setup(() => Promise.reject(new Error(context.url)))

    loader.load(context, config, callbacks)
    await flush()
    expect(callbacks.onError.mock.calls[0][0]).toEqual({ code: 0, text: 'Не удалось загрузить плейлист через прокси' })
    loader.destroy()
  })
  it.each(['abort', 'destroy'] as const)('%s cancels the request and ignores late responses', async (method) => {
    let signal: AbortSignal | undefined
    let resolve!: (value: { status: number; body: string }) => void
    const { loader, callbacks } = setup((_url, requestSignal) => {
      signal = requestSignal

      return new Promise((done) => {
        resolve = done
      })
    })

    loader.load(context, config, callbacks)
    loader[method]()
    expect(signal?.aborted).toBe(true)
    resolve({ status: 200, body: '#EXTM3U' })
    await flush()
    expect(callbacks.onSuccess).not.toHaveBeenCalled()
    expect(callbacks.onError).not.toHaveBeenCalled()
    expect(callbacks.onAbort).toHaveBeenCalledTimes(method === 'abort' ? 1 : 0)
  })
  it('cancels a stalled request at the hls timeout and reports timeout only once', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const { loader, callbacks } = setup((_url, requestSignal) => {
      signal = requestSignal

      return new Promise((_resolve, reject) => requestSignal.addEventListener('abort', () => reject(new Error('abort'))))
    })

    loader.load(context, config, callbacks)
    await vi.advanceTimersByTimeAsync(1000)
    expect(signal?.aborted).toBe(true)
    expect(callbacks.onTimeout).toHaveBeenCalledOnce()
    expect(callbacks.onError).not.toHaveBeenCalled()
    loader.destroy()
  })
})
