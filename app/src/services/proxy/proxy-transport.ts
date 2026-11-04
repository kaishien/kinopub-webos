import type { SocksProxySettings } from './proxy-settings'

interface ServiceBridge {
  onservicecallback: (message: string) => void
  call: (uri: string, payload: string) => void
  cancel: () => void
}

declare global {
  interface Window {
    PalmServiceBridge?: new () => ServiceBridge
  }
}

const SERVICE = 'luna://ru.vrnn.kinopub.proxy'
const liveBridges = new Set<ServiceBridge>()
let sequence = 0

export class ProxyTransportError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'ProxyTransportError'
  }
}

function serviceError(code: unknown): ProxyTransportError {
  switch (code) {
    case 'PROXY_AUTH':
      return new ProxyTransportError('Прокси отклонил логин или пароль')
    case 'INVALID_REQUEST':
      return new ProxyTransportError('Проверьте настройки прокси и сервера API')
    case 'REQUEST_TIMEOUT':
      return new ProxyTransportError('Прокси или сервер API не ответил вовремя', true)
    case 'PROXY_CONNECT':
    case 'NETWORK_ERROR':
      return new ProxyTransportError('Не удалось подключиться к API через прокси', true)
    case 'RESPONSE_TOO_LARGE':
      return new ProxyTransportError('Ответ сервера API слишком большой')
    case 'ABORTED':
      return new ProxyTransportError('Запрос через прокси отменён', true)
    default:
      return new ProxyTransportError('Служба прокси недоступна. Переустановите приложение с поддержкой прокси')
  }
}

/** API requests and player playlists use this transport; media segments and images retain their direct connections. */
export function proxyRequest(
  url: string,
  method: 'GET' | 'POST',
  body: string | undefined,
  proxy: SocksProxySettings,
  signal: AbortSignal,
): Promise<{ status: number; body: string }> {
  const Bridge = window.PalmServiceBridge

  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
  if (!Bridge) return Promise.reject(new ProxyTransportError('Прокси доступен только в приложении на телевизоре LG'))

  return new Promise((resolve, reject) => {
    const id = `${Date.now()}-${++sequence}`
    const bridge = new Bridge()
    let settled = false
    const finish = (error?: Error, result?: { status: number; body: string }) => {
      if (settled) return

      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      bridge.onservicecallback = () => {}

      try {
        bridge.cancel()
      } catch {
        // The platform may already have closed a one-shot request.
      }

      liveBridges.delete(bridge)
      if (error) reject(error)
      else resolve(result!)
    }

    const abort = () => {
      // Cancel the actual socket too, not just delivery of its reply to the web app.
      const cancellation = new Bridge()
      const release = () => {
        clearTimeout(cancelTimer)
        liveBridges.delete(cancellation)
        cancellation.onservicecallback = () => {}

        try {
          cancellation.cancel()
        } catch {
          // Already cancelled by the platform.
        }
      }

      const cancelTimer = setTimeout(release, 1000)

      cancellation.onservicecallback = release
      liveBridges.add(cancellation)
      try {
        cancellation.call(`${SERVICE}/cancel`, JSON.stringify({ id }))
      } catch {
        release()
      }

      finish(new DOMException('Aborted', 'AbortError'))
    }

    // ApiService normally aborts sooner; also bound the bridge in case the service never starts.
    const timer = setTimeout(abort, 10000)

    liveBridges.add(bridge)
    signal.addEventListener('abort', abort, { once: true })
    bridge.onservicecallback = (message) => {
      try {
        const response = JSON.parse(message)

        if (response.returnValue !== true) {
          finish(serviceError(response.errorCode))
        } else if (
          !Number.isInteger(response.status) ||
          response.status < 100 ||
          response.status > 599 ||
          typeof response.body !== 'string'
        ) {
          finish(new ProxyTransportError('Служба прокси вернула неверный ответ'))
        } else {
          finish(undefined, { status: response.status, body: response.body })
        }
      } catch {
        finish(new ProxyTransportError('Служба прокси вернула неверный ответ'))
      }
    }

    try {
      bridge.call(`${SERVICE}/request`, JSON.stringify({ id, url, method, body, proxy, timeoutMs: 8000 }))
    } catch {
      finish(serviceError(undefined))
    }
  })
}
