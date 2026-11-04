import { makeAutoObservable } from 'mobx'
import { API_HOSTS, type ApiService } from '@/services/api/api.service'
import type { StreamKind } from '@/services/api/api.types'
import type { StorageService } from '@/services/storage/storage.service'
import { DEFAULT_PROXY, validateProxySettings, type SocksProxySettings } from '@/services/proxy/proxy-settings'

export type QualityPreference = 'auto' | 'max' | '2160p' | '1080p' | '720p' | '480p'

export interface Settings {
  quality: QualityPreference
  stream: StreamKind
  subtitlesByDefault: boolean
  autoplayNext: boolean
  hideContinueRow: boolean
  /** Play the muted trailer behind the item screen's hero. */
  trailerPreview: boolean
  /** '' means pick the host automatically */
  apiHost: string
  proxy: SocksProxySettings
}

const DEFAULTS: Settings = {
  quality: 'auto',
  stream: 'hls4',
  subtitlesByDefault: false,
  autoplayNext: true,
  hideContinueRow: false,
  trailerPreview: true,
  apiHost: '',
  proxy: DEFAULT_PROXY,
}

export type ToggleSetting = 'subtitlesByDefault' | 'autoplayNext' | 'hideContinueRow' | 'trailerPreview'

const STORAGE_KEY = 'settings'

export class SettingsService {
  readonly values: Settings

  constructor(
    private readonly storage: StorageService,
    private readonly api: ApiService,
  ) {
    const saved = storage.get<Partial<Settings>>(STORAGE_KEY, {})

    this.values = { ...DEFAULTS, ...saved, proxy: { ...DEFAULT_PROXY, ...saved.proxy } }
    makeAutoObservable(this, {}, { autoBind: true })
    this.api.setPreferredHost(this.values.apiHost || null)
    this.api.setProxy(this.values.proxy)
  }

  get hosts(): readonly string[] {
    return API_HOSTS
  }

  set<K extends keyof Settings>(key: K, value: Settings[K]) {
    if (key === 'proxy') {
      this.setProxy(value as SocksProxySettings)

      return
    }

    this.values[key] = value
    this.storage.set(STORAGE_KEY, this.values)
    if (key === 'apiHost') this.api.setPreferredHost(this.values.apiHost || null)
  }

  setProxy(proxy: SocksProxySettings) {
    const next = { ...proxy, host: proxy.host.trim() }

    validateProxySettings(next)
    this.api.setProxy(next)
    this.values.proxy = next
    this.storage.set(STORAGE_KEY, this.values)
  }

  toggle(key: ToggleSetting) {
    this.set(key, !this.values[key])
  }
}
