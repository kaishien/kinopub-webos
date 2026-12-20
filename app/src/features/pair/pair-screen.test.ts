import { init, destroy } from '@noriginmedia/norigin-spatial-navigation'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ServicesContext } from '@/services/services'
import { fakeServices } from '@/test/fake-services'
import { PairScreen } from './pair-screen'

it('requests a new code without passing the click event as the pairing error', () => {
  const services = fakeServices()
  const start = vi.spyOn(services.auth, 'startPairing').mockResolvedValue(undefined)
  const container = document.createElement('div')
  const root = createRoot(container)

  init()
  try {
    flushSync(() => root.render(createElement(ServicesContext.Provider, { value: services }, createElement(PairScreen))))
    const buttons = container.querySelectorAll<HTMLElement>('[data-pressable]')

    Array.from(buttons)
      .find((button) => button.textContent === 'Запросить новый код')!
      .click()
    expect(start).toHaveBeenCalledExactlyOnceWith()
  } finally {
    root.unmount()
    destroy()
  }
})
