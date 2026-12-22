import { destroy, init, setFocus } from '@noriginmedia/norigin-spatial-navigation'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ServicesContext } from '@/services/services'
import { fakeServices } from '@/test/fake-services'
import { Card } from '@/shared/ui/card'

const key = (type: 'keydown' | 'keyup') =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent(type, { keyCode: 13, key: 'Enter' }))
  })

it('fires one action per OK release, including a held key with auto-repeat and a click echo', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const services = fakeServices()
  const container = document.createElement('div')
  const root = createRoot(container)
  const tap = vi.fn()
  const hold = vi.fn()
  let now = 0

  document.body.append(container)
  init()
  try {
    await act(async () =>
      root.render(
        createElement(
          ServicesContext.Provider,
          { value: services },
          createElement(Card, {
            focusKey: 'CARD',
            onPress: tap,
            onLongPress: hold,
            item: { id: 1, title: 'Film', year: 2020, type: 'movie', subtype: '', posters: { small: '', medium: '', big: '' } },
          }),
        ),
      ),
    )
    await act(async () => setFocus('CARD'))
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    await key('keydown')
    now = 100
    await key('keyup')
    expect(tap).toHaveBeenCalledOnce()
    expect(hold).not.toHaveBeenCalled()

    await key('keydown')
    now = 650
    await key('keydown')
    now = 800
    await key('keyup')
    const card = container.querySelector('div')!

    card.click()
    expect(hold).toHaveBeenCalledOnce()
    expect(tap).toHaveBeenCalledOnce()

    card.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    now += 750
    card.click()
    expect(hold).toHaveBeenCalledTimes(2)
    expect(tap).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    destroy()
    container.remove()
    vi.unstubAllGlobals()
  }
})
