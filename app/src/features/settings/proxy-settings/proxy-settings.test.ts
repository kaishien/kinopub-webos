import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServicesContext } from '@/services/services'
import { RemoteKey } from '@/services/remote/remote.service'
import { TextInput } from '@/shared/ui/text-input'
import { fakeServices } from '@/test/fake-services'
import { ProxySettings } from './proxy-settings'

vi.mock('@noriginmedia/norigin-spatial-navigation', async () => {
  const React = await import('react')

  return {
    FocusContext: React.createContext('ROOT'),
    setFocus: vi.fn(),
    doesFocusableExist: () => true,
    useFocusable: (config: { focusKey: string }) => ({
      ref: React.useRef(null),
      focusKey: config.focusKey,
      focused: false,
      hasFocusedChild: false,
      focusSelf: vi.fn(),
    }),
  }
})

describe('proxy keyboard navigation', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('consumes Enter after closing the input so navigation cannot immediately reopen it', async () => {
    const submit = vi.fn()

    await act(async () => root.render(createElement(TextInput, { focusKey: 'FIELD', onSubmit: submit })))
    const input = container.querySelector('input')!
    const reopen = vi.fn(() => input.focus())

    input.value = ' proxy.example '
    input.focus()
    window.addEventListener('keydown', reopen)
    try {
      const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: RemoteKey.Enter, bubbles: true, cancelable: true })

      input.dispatchEvent(event)
      expect(document.activeElement).not.toBe(input)
      expect(event.defaultPrevented).toBe(true)
      expect(reopen).not.toHaveBeenCalled()
      expect(submit).toHaveBeenCalledWith('proxy.example')
    } finally {
      window.removeEventListener('keydown', reopen)
    }
  })

  it('uses the first Back to close the keyboard and the next Back to close the sheet', async () => {
    const services = fakeServices()
    const close = vi.fn()

    await act(async () =>
      root.render(
        createElement(
          ServicesContext.Provider,
          { value: services },
          createElement(ProxySettings, { onClose: close, returnFocusKey: 'SET-proxy' }),
        ),
      ),
    )
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Адрес сервера"]')!

    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', keyCode: RemoteKey.Back, bubbles: true, cancelable: true }))
    expect(document.activeElement).not.toBe(input)
    expect(close).not.toHaveBeenCalled()
    expect(document.querySelector('input[aria-label="Пароль прокси"]')?.getAttribute('type')).toBe('password')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', keyCode: RemoteKey.Back, bubbles: true, cancelable: true }))
    expect(close).toHaveBeenCalledOnce()
  })
})
