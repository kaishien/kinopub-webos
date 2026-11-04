import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeServices, type FakeServices } from '@/test/fake-services'
import { ProxySettingsViewModel } from './proxy-settings.view-model'

describe('ProxySettingsViewModel', () => {
  let services: FakeServices
  let vm: ProxySettingsViewModel

  beforeEach(() => {
    services = fakeServices()
    vm = new ProxySettingsViewModel(services)
  })

  function fill() {
    vm.toggle()
    vm.set('host', ' proxy.example ')
    vm.set('port', '1080')
    vm.set('username', 'user')
    vm.set('password', ' password ')
  }

  it('keeps edits separate from saved settings until applied', () => {
    fill()

    expect(services.settings.values.proxy.enabled).toBe(false)
    expect(services.settings.values.proxy.host).toBe('')
    expect(services.settings.values.proxy.password).toBe('')
    vm.dispose()
    expect(services.storage.get('settings', null)).toBeNull()
  })

  it('rejects an invalid enabled proxy without cancelling or changing active queries', async () => {
    const cancel = vi.spyOn(services.queryClient, 'cancelQueries')

    vm.toggle()
    expect(await vm.save()).toBe(false)
    expect(vm.error).not.toBe('')
    expect(cancel).not.toHaveBeenCalled()
    expect(services.settings.values.proxy.enabled).toBe(false)
  })

  it.each(['', '0', '65536', '8.5', '1e3', '1080x'])('rejects invalid port %j before making a probe', async (port) => {
    fill()
    vm.set('port', port)
    await vm.check()

    expect(services.api.checkProxy).not.toHaveBeenCalled()
    expect(vm.error).toContain('Порт')
    expect(vm.checking).toBe(false)
  })

  it('checks a disabled draft without enabling it or saving credentials', async () => {
    vm.set('host', 'proxy.example')
    await vm.check()

    expect(services.api.checkProxy).toHaveBeenCalledWith(
      { enabled: true, host: 'proxy.example', port: 1080, username: '', password: '' },
      expect.any(AbortSignal),
    )
    expect(vm.message).toContain('доступен')
    expect(vm.enabled).toBe(false)
    expect(services.settings.values.proxy.enabled).toBe(false)
    expect(services.storage.get('settings', null)).toBeNull()
  })

  it('reports proxy errors without changing the working settings', async () => {
    fill()
    services.api.checkProxy.mockRejectedValue(new Error('Прокси отклонил логин или пароль'))
    await vm.check()

    expect(vm.error).toBe('Прокси отклонил логин или пароль')
    expect(vm.message).toBe('')
    expect(vm.checking).toBe(false)
    expect(services.settings.values.proxy.enabled).toBe(false)
  })

  it('cancels an obsolete probe on edit and ignores its eventual result', async () => {
    let resolve!: () => void

    services.api.checkProxy.mockReturnValue(
      new Promise<void>((done) => {
        resolve = done
      }),
    )
    fill()
    const pending = vm.check()
    const signal = services.api.checkProxy.mock.calls[0][1]

    expect(vm.checking).toBe(true)
    vm.set('host', 'other.example')
    expect(signal?.aborted).toBe(true)
    resolve()
    await pending
    expect(vm.message).toBe('')
    expect(vm.checking).toBe(false)
  })

  it('cancels a probe when the sheet closes', async () => {
    let reject!: (error: Error) => void

    services.api.checkProxy.mockReturnValue(
      new Promise<void>((_resolve, fail) => {
        reject = fail
      }),
    )
    fill()
    const pending = vm.check()
    const signal = services.api.checkProxy.mock.calls[0][1]

    vm.dispose()
    expect(signal?.aborted).toBe(true)
    reject(new Error('late failure'))
    await pending
    expect(vm.error).toBe('')
  })

  it('cancels old queries before applying then refreshes authentication and catalogue without logging out', async () => {
    const events: string[] = []
    const cancel = vi.spyOn(services.queryClient, 'cancelQueries').mockImplementation(async () => {
      events.push('cancel')
    })
    const setProxy = vi.spyOn(services.settings, 'setProxy')
    const init = vi.spyOn(services.auth, 'init').mockImplementation(async () => {
      events.push('auth')
    })
    const invalidate = vi.spyOn(services.queryClient, 'invalidateQueries').mockImplementation(async () => {
      events.push('invalidate')
    })
    const logout = vi.spyOn(services.auth, 'logout')

    fill()
    expect(await vm.save()).toBe(true)
    expect(cancel).toHaveBeenCalledOnce()
    expect(setProxy).toHaveBeenCalledWith({ enabled: true, host: 'proxy.example', port: 1080, username: 'user', password: ' password ' })
    expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(setProxy.mock.invocationCallOrder[0])
    expect(setProxy.mock.invocationCallOrder[0]).toBeLessThan(init.mock.invocationCallOrder[0])
    expect(invalidate).toHaveBeenCalledOnce()
    expect(events).toEqual(['cancel', 'auth', 'invalidate'])
    expect(logout).not.toHaveBeenCalled()
    expect(services.storage.get('settings', {})).toMatchObject({ proxy: { enabled: true, password: ' password ' } })
  })

  it('lets the user disable a proxy even if its draft is incomplete', async () => {
    vi.spyOn(services.auth, 'init').mockResolvedValue()
    services.settings.setProxy({ enabled: true, host: 'proxy.example', port: 1080, username: '', password: '' })
    vm = new ProxySettingsViewModel(services)
    vm.toggle()
    vm.set('host', '')
    vm.set('port', '')

    expect(await vm.save()).toBe(true)
    expect(services.settings.values.proxy).toMatchObject({ enabled: false, port: 1080 })
  })

  it('does not apply settings if the sheet closes while query cancellation is pending', async () => {
    let resolve!: () => void

    vi.spyOn(services.queryClient, 'cancelQueries').mockReturnValue(
      new Promise<void>((done) => {
        resolve = done
      }),
    )
    fill()
    const pending = vm.save()

    vm.dispose()
    resolve()
    expect(await pending).toBe(false)
    expect(services.settings.values.proxy.enabled).toBe(false)
  })
})
