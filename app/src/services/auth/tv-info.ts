const SYSTEM_INFO = 'luna://com.webos.service.tv.systemproperty/getSystemInfo'

// LG switched from webOS 6 to year-based names with SDK 7 (webOS 22).
const PLATFORM_BY_SDK: Record<number, number> = { 6: 6, 7: 22, 8: 23, 9: 24, 10: 25, 11: 26 }

export async function tvInfo() {
  const Bridge = window.PalmServiceBridge

  if (!Bridge) return null

  const result = await new Promise<string>((resolve, reject) => {
    const bridge = new Bridge()
    const timer = setTimeout(() => {
      reject(new Error('TV information timed out'))
      try {
        bridge.cancel()
      } catch {
        // The one-shot request may already have closed on the TV.
      }
    }, 3000)

    bridge.onservicecallback = (message) => {
      clearTimeout(timer)
      resolve(message)
    }

    try {
      bridge.call(SYSTEM_INFO, JSON.stringify({ keys: ['modelName', 'sdkVersion'] }))
    } catch (error) {
      clearTimeout(timer)
      reject(error)
    }
  })
  const { returnValue, modelName, sdkVersion } = JSON.parse(result)

  if (returnValue !== true || typeof modelName !== 'string' || typeof sdkVersion !== 'string') return null

  const model = modelName.trim().replace(/^(?:LG\s+)+/i, '')
  const platform = PLATFORM_BY_SDK[Number(sdkVersion.split('.')[0])]

  if (!model || !platform || /^(unknown|LG)$/i.test(model)) return null

  return { hardware: `LG ${model}`, software: `KinoPub ${__APP_VERSION__} (webOS ${platform})` }
}
