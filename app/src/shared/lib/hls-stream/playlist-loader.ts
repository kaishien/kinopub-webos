import type { HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, PlaylistLoaderContext } from 'hls.js'

export type PlaylistRequest = (url: string, signal: AbortSignal) => Promise<{ status: number; body: string }> | null

/** Keep CDN playlists on hls.js's transport; API playlists use the same proxy as the catalogue. */
export function createPlaylistLoader(request: PlaylistRequest) {
  return class PlaylistLoader implements Loader<PlaylistLoaderContext> {
    private readonly direct: Loader<PlaylistLoaderContext>
    private controller: AbortController | null = null
    private timer: ReturnType<typeof setTimeout> | undefined
    private callbacks: LoaderCallbacks<PlaylistLoaderContext> | null = null
    context: PlaylistLoaderContext | null = null

    constructor(config: HlsConfig) {
      this.direct = new config.loader(config) as Loader<PlaylistLoaderContext>
    }

    get stats() {
      return this.direct.stats
    }

    load(context: PlaylistLoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<PlaylistLoaderContext>) {
      const controller = new AbortController()
      const response = request(context.url, controller.signal)

      this.context = context
      if (!response) {
        this.direct.load(context, config, callbacks)

        return
      }

      this.controller = controller
      this.callbacks = callbacks
      const stats = this.stats

      stats.loading.start = performance.now()
      this.timer = setTimeout(
        () => {
          this.callbacks = null
          controller.abort()
          stats.aborted = true
          callbacks.onTimeout(stats, context, null)
        },
        Math.min(config.loadPolicy.maxTimeToFirstByteMs, config.loadPolicy.maxLoadTimeMs),
      )
      void response.then(
        ({ status, body }) => {
          if (!this.callbacks) return

          this.finish()
          stats.loading.first = stats.loading.end = performance.now()
          stats.loaded = stats.total = new TextEncoder().encode(body).length
          if (status >= 200 && status < 300) {
            // Preserve the signed source URL as the base for relative playlist/segment references.
            callbacks.onSuccess({ url: context.url, data: body, code: status }, stats, context, null)
          } else callbacks.onError({ code: status, text: `HTTP ${status}` }, context, null, stats)
        },
        () => {
          if (!this.callbacks) return

          this.finish()
          callbacks.onError({ code: 0, text: 'Не удалось загрузить плейлист через прокси' }, context, null, stats)
        },
      )
    }

    abort() {
      if (!this.controller) {
        this.direct.abort()

        return
      }

      const callbacks = this.callbacks

      this.finish()
      this.stats.aborted = true
      this.controller.abort()
      if (this.context) callbacks?.onAbort?.(this.stats, this.context, null)
    }

    destroy() {
      this.finish()
      this.controller?.abort()
      this.direct.destroy()
      this.context = null
    }

    getCacheAge() {
      return this.controller ? null : (this.direct.getCacheAge?.() ?? null)
    }

    getResponseHeader(name: string) {
      return this.controller ? null : (this.direct.getResponseHeader?.(name) ?? null)
    }

    private finish() {
      clearTimeout(this.timer)
      this.callbacks = null
    }
  }
}
