import { init, destroy } from '@noriginmedia/norigin-spatial-navigation'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ServicesContext } from '@/services/services'
import { fakeServices } from '@/test/fake-services'
import { Rail } from './rail'

it('opens cartoons from the menu between series and anime', () => {
  const services = fakeServices()
  const reset = vi.spyOn(services.router, 'reset')
  const container = document.createElement('div')
  const root = createRoot(container)

  init()
  try {
    flushSync(() => root.render(createElement(ServicesContext.Provider, { value: services }, createElement(Rail))))
    const items = Array.from(container.querySelectorAll<HTMLElement>('[data-pressable]'))
    const index = items.findIndex((item) => item.textContent === 'Сериалы')

    expect(items.slice(index, index + 3).map((item) => item.textContent)).toEqual(['Сериалы', 'Мультфильмы', 'Аниме'])
    expect(items[index + 1].querySelector('svg')).not.toBeNull()
    items[index + 1].click()
    expect(reset).toHaveBeenCalledExactlyOnceWith('/catalog/cartoons')
  } finally {
    root.unmount()
    destroy()
  }
})
