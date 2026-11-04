export interface SocksProxySettings {
  enabled: boolean
  host: string
  port: number
  username: string
  password: string
}

export const DEFAULT_PROXY: SocksProxySettings = {
  enabled: false,
  host: '',
  port: 1080,
  username: '',
  password: '',
}

/** The host field is deliberately not a URL: credentials belong in separate, masked fields. */
export function validateProxySettings(proxy: SocksProxySettings): void {
  if (!proxy.enabled) return
  if (!proxy.host.trim() || !/^[a-zA-Z0-9.-]+$/.test(proxy.host.trim())) {
    throw new Error('Укажите IP-адрес или имя сервера без протокола и порта')
  }
  if (!Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535) {
    throw new Error('Порт должен быть числом от 1 до 65535')
  }
  if ((proxy.username.length === 0) !== (proxy.password.length === 0)) {
    throw new Error('Укажите и логин, и пароль либо оставьте оба поля пустыми')
  }
  if ([proxy.username, proxy.password].some((value) => new TextEncoder().encode(value).length > 255)) {
    throw new Error('Логин и пароль должны быть не длиннее 255 байт')
  }
}
