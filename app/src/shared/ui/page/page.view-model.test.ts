import { describe, expect, it, vi } from 'vitest'
import { PageViewModel } from './page.view-model'

function page(stackHeight: number, viewport = 1080) {
  const vm = new PageViewModel(120, 0, viewport, false)
  const stack = { offsetHeight: stackHeight } as HTMLElement

  vm.setStack(stack)

  return vm
}

describe('PageViewModel.reveal', () => {
  it('tracks actual row changes and starts fresh after a reversal, wheel input or pause', () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    const vm = new PageViewModel(24, 0, 770, true)
    const stack = { offsetHeight: 6000 } as HTMLElement
    const focus = (index: number) => vm.reveal({ offsetTop: index * 405, offsetHeight: 377, offsetParent: stack } as unknown as HTMLElement)

    vm.setStack(stack)
    focus(1)
    expect(vm.glideMs).toBeUndefined()
    vi.advanceTimersByTime(80)
    focus(1)
    vi.advanceTimersByTime(85)
    focus(2)
    expect(vm.glideMs).toBe(181)
    vi.advanceTimersByTime(150)
    focus(3)
    expect(vm.glideMs).toBe(166)
    vi.advanceTimersByTime(150)
    focus(2)
    expect(vm.glideMs).toBeUndefined()
    vi.advanceTimersByTime(150)
    focus(1)
    expect(vm.glideMs).toBe(166)
    vm.scrollBy(100)
    expect(vm.glideMs).toBeUndefined()
    vi.advanceTimersByTime(150)
    focus(1)
    expect(vm.glideMs).toBeUndefined()
    vi.advanceTimersByTime(260)
    focus(0)
    expect(vm.glideMs).toBeUndefined()
  })

  it('does not scroll for focus taken by the pointer', () => {
    let pointer = false
    const vm = new PageViewModel(120, 0, 1080, false, () => pointer)
    const stack = { offsetHeight: 5000 } as HTMLElement
    const row = { offsetTop: 2000, offsetHeight: 400, offsetParent: stack } as unknown as HTMLElement

    vm.setStack(stack)
    pointer = true
    vm.reveal(row)
    expect(vm.offset).toBe(0)
    pointer = false
    vm.reveal(row)
    expect(vm.offset).toBeGreaterThan(0)
  })
})

describe('PageViewModel.reveal near the end', () => {
  const stack = { offsetHeight: 1500 } as HTMLElement
  const row = (offsetTop: number) => ({ offsetTop, offsetHeight: 96, offsetParent: stack }) as unknown as HTMLElement

  it('shows the whole tail of a plain page when the focused row is close to the bottom', () => {
    const vm = new PageViewModel(120, 0, 1080, false)

    vm.setStack(stack)
    vm.reveal(row(1380))
    expect(vm.offset).toBe(1500 + 60 - 1080)
  })

  it('keeps the minimal scroll for rows far from the end and the pinned rule on hero pages', () => {
    const plain = new PageViewModel(120, 0, 1080, false)
    const tall = { offsetHeight: 3000 } as HTMLElement

    plain.setStack(tall)
    plain.reveal({ offsetTop: 1100, offsetHeight: 96, offsetParent: tall } as unknown as HTMLElement)
    expect(plain.offset).toBe(1100 + 96 + 60 - 1080)

    const hero = new PageViewModel(120, 0, 770, true)

    hero.setStack(stack)
    hero.reveal(row(1380))
    expect(hero.offset).toBe(1380 - 120)
  })
})

describe('PageViewModel.scrollBy', () => {
  it('moves one fixed step per wheel notch regardless of the delta size', () => {
    const vm = page(5000)

    vm.scrollBy(100)
    expect(vm.offset).toBe(240)
    vm.scrollBy(1)
    expect(vm.offset).toBe(480)
    vm.scrollBy(-3000)
    expect(vm.offset).toBe(240)
  })

  it('stays within the content and ignores zero deltas', () => {
    const vm = page(1500)

    vm.scrollBy(-100)
    expect(vm.offset).toBe(0)
    vm.scrollBy(100)
    vm.scrollBy(100)
    vm.scrollBy(100)
    expect(vm.offset).toBe(1500 + 60 - 1080)
    vm.scrollBy(0)
    expect(vm.offset).toBe(1500 + 60 - 1080)
  })

  it('does nothing for content that fits or without a stack', () => {
    expect(() => new PageViewModel(120, 0, 1080, false).scrollBy(100)).not.toThrow()
    const vm = page(800)

    vm.scrollBy(100)
    expect(vm.offset).toBe(0)
  })
})
