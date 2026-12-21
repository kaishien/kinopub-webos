import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiService } from '@/services/api/api.service'
import { DEFAULT_PROXY, validateProxySettings } from './proxy-settings'
import { proxyRequest } from './proxy-transport'

class Bridge {
  static calls: { bridge: Bridge; uri: string; payload: Record<string, unknown> }[] = []
  onservicecallback = (_message: string) => {}
  cancel = vi.fn()
  call(uri: string, payload: string) {
    Bridge.calls.push({ bridge: this, uri, payload: JSON.parse(payload) })
  }
}

const proxy = { ...DEFAULT_PROXY, enabled: true, host: 'proxy.example', username: 'name', password: 'secret' }
const response = (index: number, body: unknown, status = 200) =>
  Bridge.calls[index].bridge.onservicecallback(JSON.stringify({ returnValue: true, status, body: JSON.stringify(body) }))

beforeEach(() => {
  Bridge.calls = []
  vi.stubGlobal('PalmServiceBridge', Bridge)
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => vi.unstubAllGlobals())

describe('proxy transport', () => {
  it('carries API authentication and form bodies through the service, never fetch', async () => {
    const api = new ApiService()

    api.setToken('account-token')
    api.setProxy(proxy)
    const result = api.request('/v1/bookmarks/create', {}, { method: 'POST', form: { title: 'My list' } })

    expect(Bridge.calls[0].payload).toMatchObject({
      url: 'https://api.boramoraboom.ru/v1/bookmarks/create?access_token=account-token',
      method: 'POST',
      body: 'title=My+list',
      proxy,
    })
    response(0, { folder: { id: 5 } })
    await expect(result).resolves.toEqual({ folder: { id: 5 } })
    expect(fetch).not.toHaveBeenCalled()
    expect(Bridge.calls[0].bridge.cancel).toHaveBeenCalledOnce()
  })

  it('forwards exactly the device form through the webOS service', async () => {
    const api = new ApiService()

    api.setProxy(proxy)
    const result = api.notifyDevice('KinoPub webOS', 'LG OLED55G6RLA', 'KinoPub 1.5.0 (webOS 26)')

    expect(Bridge.calls[0].payload).toMatchObject({
      url: expect.stringMatching(/\/v1\/device\/notify$/),
      method: 'POST',
      body: 'title=KinoPub+webOS&hardware=LG+OLED55G6RLA&software=KinoPub+1.5.0+%28webOS+26%29',
    })
    response(0, { status: 200 })
    await result
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps API host fallback inside the proxy', async () => {
    const api = new ApiService()

    api.setProxy(proxy)
    const result = api.user()

    Bridge.calls[0].bridge.onservicecallback(JSON.stringify({ returnValue: false, errorCode: 'NETWORK_ERROR' }))
    await vi.waitFor(() => expect(Bridge.calls).toHaveLength(2))
    expect(Bridge.calls[1].payload.url).toBe('https://api.teleos.club/v1/user')
    response(1, { user: { username: 'test' } })
    await expect(result).resolves.toEqual({ username: 'test' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not retry bad proxy credentials against every API host or expose raw service errors', async () => {
    const api = new ApiService()

    api.setProxy(proxy)
    const result = api.user()

    Bridge.calls[0].bridge.onservicecallback(JSON.stringify({ returnValue: false, errorCode: 'PROXY_AUTH', errorText: 'secret' }))
    await expect(result).rejects.toMatchObject({ status: 0, message: 'Прокси отклонил логин или пароль' })
    expect(Bridge.calls).toHaveLength(1)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('tests without account credentials and accepts an API 401 without refreshing the account', async () => {
    const api = new ApiService()

    api.setToken('private-token')
    api.onUnauthorized = vi.fn()
    const result = api.checkProxy(proxy)

    expect(Bridge.calls[0].payload.url).toBe('https://api.boramoraboom.ru/v1/user')
    response(0, { error: 'unauthorized' }, 401)
    await expect(result).resolves.toBeUndefined()
    expect(api.onUnauthorized).not.toHaveBeenCalled()
  })

  it('still refreshes an expired API token through the proxy and retries once', async () => {
    const api = new ApiService()

    api.setProxy(proxy)
    api.setToken('expired')
    api.onUnauthorized = vi.fn(async () => {
      const token = await api.refreshToken('refresh-value')

      api.setToken(token.access_token)

      return true
    })
    const result = api.user()

    response(0, {}, 401)
    await vi.waitFor(() => expect(Bridge.calls).toHaveLength(2))
    expect(Bridge.calls[1].payload).toMatchObject({ method: 'POST' })
    expect(Bridge.calls[1].payload.url).toContain('/oauth2/token?')
    expect(Bridge.calls[1].payload.url).not.toContain('access_token=')
    response(1, { access_token: 'renewed' })
    await vi.waitFor(() => expect(Bridge.calls).toHaveLength(3))
    expect(Bridge.calls[2].payload.url).toContain('access_token=renewed')
    response(2, { user: { username: 'test' } })
    await expect(result).resolves.toEqual({ username: 'test' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('cancels service work on caller abort and never fails over afterward', async () => {
    const api = new ApiService()
    const controller = new AbortController()

    api.setProxy(proxy)
    const result = api.user(controller.signal)

    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(Bridge.calls[1]).toMatchObject({ uri: 'luna://ru.vrnn.kinopub.proxy/cancel', payload: { id: Bridge.calls[0].payload.id } })
    Bridge.calls[1].bridge.onservicecallback('{"returnValue":true}')
    response(0, { user: { username: 'late' } })
    expect(Bridge.calls).toHaveLength(2)
  })

  it('aborts in-flight work when switching transport and uses direct fetch after disabling', async () => {
    const api = new ApiService()

    api.setProxy(proxy)
    const old = api.user()

    api.setProxy({ ...proxy, enabled: false })
    await expect(old).rejects.toMatchObject({ name: 'AbortError' })
    Bridge.calls[1].bridge.onservicecallback('{"returnValue":true}')
    vi.mocked(fetch).mockResolvedValue({ ok: true, status: 200, text: async () => '{"user":{"username":"direct"}}' } as Response)
    await expect(api.user()).resolves.toEqual({ username: 'direct' })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('fails clearly outside webOS without falling back to a direct request', async () => {
    vi.stubGlobal('PalmServiceBridge', undefined)
    const api = new ApiService()

    api.setProxy(proxy)
    await expect(api.user()).rejects.toMatchObject({ message: 'Прокси доступен только в приложении на телевизоре LG' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('bounds an unresponsive bridge and cleans cancellation callbacks', async () => {
    vi.useFakeTimers()
    const result = proxyRequest('https://api.teleos.club/v1/user', 'GET', undefined, proxy, new AbortController().signal)
    const error = expect(result).rejects.toMatchObject({ name: 'AbortError' })

    await vi.advanceTimersByTimeAsync(10000)
    await error
    expect(Bridge.calls[1].uri).toContain('/cancel')
    await vi.advanceTimersByTimeAsync(1000)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('proxy validation', () => {
  it.each([
    { host: 'socks5://user:secret@proxy.example' },
    { host: 'proxy.example:1080' },
    { port: 0 },
    { port: 65536 },
    { port: 1.5 },
    { username: '' },
    { password: 'я'.repeat(128) },
  ])('rejects invalid configuration %j', (patch) => {
    expect(() => validateProxySettings({ ...proxy, ...patch })).toThrow()
  })

  it('allows disabling an unfinished configuration and using proxies without authentication', () => {
    expect(() => validateProxySettings(DEFAULT_PROXY)).not.toThrow()
    expect(() => validateProxySettings({ ...proxy, username: '', password: '' })).not.toThrow()
  })
})
