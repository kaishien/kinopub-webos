import { makeAutoObservable, runInAction } from 'mobx'
import type { Services } from '@/services/services'
import { validateProxySettings, type SocksProxySettings } from '@/services/proxy/proxy-settings'

type TextField = 'host' | 'port' | 'username' | 'password'

export class ProxySettingsViewModel {
  enabled: boolean
  host: string
  port: string
  username: string
  password: string
  checking = false
  saving = false
  message = ''
  error = ''

  private checkController: AbortController | null = null
  private disposed = false

  constructor(private readonly services: Services) {
    const proxy = services.settings.values.proxy

    this.enabled = proxy.enabled
    this.host = proxy.host
    this.port = String(proxy.port)
    this.username = proxy.username
    this.password = proxy.password
    makeAutoObservable<this, 'services' | 'checkController' | 'disposed'>(
      this,
      { services: false, checkController: false, disposed: false },
      { autoBind: true },
    )
  }

  set(field: TextField, value: string) {
    if (this.saving) return

    this.cancelCheck()
    this[field] = value
    this.message = ''
    this.error = ''
  }

  toggle() {
    if (this.saving) return

    this.cancelCheck()
    this.enabled = !this.enabled
    this.message = ''
    this.error = ''
  }

  private snapshot(enabled = this.enabled): SocksProxySettings {
    const proxy = {
      enabled,
      host: this.host.trim(),
      port: /^\d+$/.test(this.port.trim()) ? Number(this.port) : enabled ? NaN : this.services.settings.values.proxy.port,
      username: this.username,
      password: this.password,
    }

    validateProxySettings(proxy)

    return proxy
  }

  async check() {
    if (this.checking || this.saving) return

    this.error = ''
    this.message = ''
    const controller = new AbortController()

    this.checkController = controller
    try {
      const proxy = this.snapshot(true)

      this.checking = true
      await this.services.api.checkProxy(proxy, controller.signal)
      if (controller.signal.aborted || this.disposed) return

      runInAction(() => {
        this.message = 'Прокси работает. Сервер Кинопаба доступен.'
      })
    } catch (error) {
      if (controller.signal.aborted || this.disposed) return

      runInAction(() => {
        this.error = error instanceof Error ? error.message : 'Не удалось проверить прокси'
      })
    } finally {
      if (this.checkController === controller) {
        this.checkController = null
        runInAction(() => {
          this.checking = false
        })
      }
    }
  }

  async save(): Promise<boolean> {
    if (this.saving || this.disposed) return false

    this.cancelCheck()
    this.error = ''
    try {
      const proxy = this.snapshot()

      this.saving = true
      await this.services.queryClient.cancelQueries()
      if (this.disposed) return false

      this.services.settings.setProxy(proxy)
      void this.services.auth.init()
      void this.services.queryClient.invalidateQueries()
      this.services.ui.showToast(proxy.enabled ? 'Прокси включён для каталога и входа' : 'Прокси выключен')

      return true
    } catch (error) {
      if (!this.disposed) {
        runInAction(() => {
          this.error = error instanceof Error ? error.message : 'Не удалось сохранить прокси'
        })
      }

      return false
    } finally {
      runInAction(() => {
        this.saving = false
      })
    }
  }

  private cancelCheck() {
    this.checkController?.abort()
    this.checkController = null
    this.checking = false
  }

  dispose() {
    this.disposed = true
    this.cancelCheck()
  }
}
