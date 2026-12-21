import type { FragmentLoaderContext, HlsConfig, LoaderCallbacks, LoaderConfiguration, LoaderStats } from 'hls.js'
import { describe, expect, it, vi } from 'vitest'
import { reuseBandwidthProbe } from './probe-loader'

function setup() {
  const data = new ArrayBuffer(16)
  const download = vi.fn()
  const Loader = reuseBandwidthProbe(
    class {
      context: FragmentLoaderContext | null = null
      stats = { loading: { start: 5, first: 10, end: 30 }, loaded: data.byteLength } as LoaderStats
      destroy = vi.fn()
      abort = vi.fn()
      load(context: FragmentLoaderContext, _: LoaderConfiguration, callbacks: LoaderCallbacks<FragmentLoaderContext>) {
        download(context.url)
        callbacks.onSuccess({ url: context.url, data }, this.stats, context, null)
      }
    },
  )
  const context = { url: 'segment.ts', frag: { type: 'main', sn: 5, bitrateTest: true } } as FragmentLoaderContext
  const load = (request: FragmentLoaderContext) => {
    const callbacks = { onProgress: vi.fn(), onSuccess: vi.fn(), onTimeout: vi.fn(), onError: vi.fn() }

    new Loader({} as HlsConfig).load(request, {} as LoaderConfiguration, callbacks)

    return callbacks
  }

  load(context)
  context.frag.bitrateTest = false

  return { context, download, load, data }
}

describe('bandwidth probe', () => {
  it('passes the probe once to progressive playback when Auto chooses the same fragment', async () => {
    const { context, download, load, data } = setup()
    const callbacks = load(context)

    await Promise.resolve()
    expect(download).toHaveBeenCalledOnce()
    expect(callbacks.onProgress).toHaveBeenCalledWith(expect.objectContaining({ loaded: data.byteLength }), context, data, null)
    expect(callbacks.onSuccess).toHaveBeenCalledOnce()
    load(context)
    expect(download).toHaveBeenCalledTimes(2)
  })

  it('ignores interleaved audio and never replays bytes for another fragment at the same URL', async () => {
    const { context, download, load } = setup()

    load({ ...context, frag: { ...context.frag, type: 'audio' } } as FragmentLoaderContext)
    const callbacks = load({ ...context, frag: { ...context.frag, sn: 6 } } as FragmentLoaderContext)

    await Promise.resolve()
    expect(download).toHaveBeenCalledTimes(3)
    expect(callbacks.onProgress).not.toHaveBeenCalled()
  })
})
