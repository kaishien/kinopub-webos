import type { FragmentLoaderConstructor, FragmentLoaderContext, LoaderCallbacks, LoaderConfiguration, LoaderStats } from 'hls.js'

/** Auto discards its bandwidth probe, even if it then chooses the very same fragment. */
export function reuseBandwidthProbe(Loader: FragmentLoaderConstructor): FragmentLoaderConstructor {
  let probe: { context: FragmentLoaderContext; data: ArrayBuffer; stats: LoaderStats } | undefined

  return class extends Loader {
    override load(context: FragmentLoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<FragmentLoaderContext>) {
      const { frag } = context

      if (frag.type !== 'main' || frag.sn === 'initSegment' || context.part) return super.load(context, config, callbacks)

      const saved = probe

      probe = undefined
      if (frag.bitrateTest) {
        return super.load(context, config, {
          ...callbacks,
          onSuccess(response, stats, request, details) {
            if (response.data instanceof ArrayBuffer && !request.resetIV) probe = { context: request, data: response.data, stats }

            callbacks.onSuccess(response, stats, request, details)
          },
        })
      }
      if (
        !saved ||
        saved.context.frag !== frag ||
        saved.context.url !== context.url ||
        saved.context.rangeStart !== context.rangeStart ||
        saved.context.rangeEnd !== context.rangeEnd
      ) {
        return super.load(context, config, callbacks)
      }

      this.context = context
      // Preserve the actual transfer timing for ABR, not the speed of the in-memory read.
      this.stats.loading = saved.stats.loading
      this.stats.loaded = this.stats.total = saved.data.byteLength
      queueMicrotask(() => {
        if (!this.context || this.stats.aborted) return

        callbacks.onProgress?.(this.stats, context, saved.data, null)
        callbacks.onSuccess({ url: context.url, data: saved.data, code: 200 }, this.stats, context, null)
      })
    }
  }
}
