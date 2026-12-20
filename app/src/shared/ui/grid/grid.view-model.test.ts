import { observable } from 'mobx'
import { afterEach, expect, it, vi } from 'vitest'
import type { ItemShort } from '@/services/api/api.types'
import type { ImageService } from '@/services/images/image.service'
import type { PageViewModel } from '@/shared/ui/page'
import { GridViewModel } from './grid.view-model'

function setup() {
  const jobs = new Map<number, () => void>()
  let handleId = 0

  vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
    jobs.set(++handleId, callback)

    return handleId
  })
  vi.stubGlobal('cancelIdleCallback', (handle: number) => jobs.delete(handle))

  const page = observable({ offset: 0, glideMs: undefined as number | undefined, viewport: 770, offsetOf: () => 100 })

  const images = { prefetch: vi.fn() } as unknown as ImageService
  const items = Array.from({ length: 180 }, (_, id) => ({ id, posters: { medium: '' } }) as ItemShort)
  const grid = new GridViewModel(page as unknown as PageViewModel, images, 6, 405, items, {
    onPress: vi.fn(),
    onFocus: vi.fn(),
    onBlur: vi.fn(),
  })
  const focus = (index: number, glideMs?: number) => {
    page.glideMs = glideMs
    page.offset = 100 + index * 405 - 24
  }

  grid.setRoot(document.createElement('div'))
  focus(6)

  return { page, grid, jobs, focus, rows: () => grid.list.items.map((row) => row.index) }
}

afterEach(() => vi.unstubAllGlobals())

it('moves the page immediately while the next focus target stays mounted until idle', () => {
  const { page, grid, jobs, focus, rows } = setup()
  const before = rows()

  focus(7, 180)
  expect(page.offset).toBe(100 + 7 * 405 - 24)
  expect(rows()).toEqual(before)
  expect(rows()).toContain(8)
  expect(jobs.size).toBe(1)
  jobs.forEach((run) => run())
  expect(grid.list.lastIndex).toBe(before.at(-1)! + 1)
  grid.dispose()
})

it('keeps up without idle time and cancels stale work on reverse, wheel and disposal', () => {
  const { page, grid, jobs, focus, rows } = setup()

  focus(7, 180)
  focus(8, 180)
  expect(jobs.size).toBe(0)
  expect(rows()).toContain(9)
  focus(9, 180)
  focus(8)
  expect(jobs.size).toBe(0)
  expect(rows()).toContain(7)
  focus(7, 180)
  expect(jobs.size).toBe(1)
  page.glideMs = undefined
  page.offset -= 240
  expect(jobs.size).toBe(0)
  focus(6)
  focus(5, 180)
  expect(jobs.size).toBe(1)
  grid.dispose()
  expect(jobs.size).toBe(0)
})
