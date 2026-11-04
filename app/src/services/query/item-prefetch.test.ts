import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { observable } from 'mobx'
import { Query } from 'mobx-tanstack-query'
import type { ApiService } from '@/services/api/api.service'
import type { Item, ItemShort } from '@/services/api/api.types'
import type { FocusedItem } from '@/services/ui/ui.service'
import { ItemPrefetch } from './item-prefetch'
import { ITEM_STALE_MS, itemQueryKey } from './item-query-key'
import { createQueryClient } from './query-client'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })

  return { promise, resolve, reject }
}

const cleanups: Array<() => void> = []

function setup() {
  const api = { item: vi.fn<ApiService['item']>() }
  const client = createQueryClient()
  const ui = observable({ focused: null as FocusedItem | null })
  const prefetch = new ItemPrefetch(api, client, ui)
  const focus = (id: number | null) => {
    ui.focused = id === null ? null : { item: { id } as ItemShort }
  }

  cleanups.push(() => {
    prefetch.dispose()
    client.clear()
  })

  return { api, client, prefetch, focus }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

describe('ItemPrefetch', () => {
  it('waits 400 ms and only requests the card where focus stops', async () => {
    const { api, focus } = setup()

    api.item.mockResolvedValue({ id: 3 } as Item)
    focus(1)
    await vi.advanceTimersByTimeAsync(200)
    focus(2)
    await vi.advanceTimersByTimeAsync(200)
    focus(3)
    await vi.advanceTimersByTimeAsync(399)
    expect(api.item).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(api.item).toHaveBeenCalledExactlyOnceWith(3, expect.any(AbortSignal))
  })

  it.each(['blur', 'dispose'])('cancels the pending dwell on %s', async (action) => {
    const { api, focus, prefetch } = setup()

    focus(1)
    await vi.advanceTimersByTimeAsync(399)
    if (action === 'blur') focus(null)
    else prefetch.dispose()

    await vi.advanceTimersByTimeAsync(1000)
    expect(api.item).not.toHaveBeenCalled()
  })

  it('keeps only the newest settled card waiting behind an in-flight request', async () => {
    const { api, focus } = setup()
    const first = deferred<Item>()

    api.item.mockReturnValueOnce(first.promise).mockResolvedValue({ id: 3 } as Item)
    focus(1)
    await vi.advanceTimersByTimeAsync(400)
    focus(2)
    await vi.advanceTimersByTimeAsync(400)
    focus(3)
    await vi.advanceTimersByTimeAsync(400)
    expect(api.item).toHaveBeenCalledTimes(1)

    first.resolve({ id: 1 } as Item)
    await vi.advanceTimersByTimeAsync(0)
    expect(api.item.mock.calls.map(([id]) => id)).toEqual([1, 3])
  })

  it('drops a queued card when focus leaves while the first request is running', async () => {
    const { api, focus } = setup()
    const first = deferred<Item>()

    api.item.mockReturnValue(first.promise)
    focus(1)
    await vi.advanceTimersByTimeAsync(400)
    focus(2)
    await vi.advanceTimersByTimeAsync(400)
    focus(null)
    first.resolve({ id: 1 } as Item)
    await vi.advanceTimersByTimeAsync(0)
    expect(api.item).toHaveBeenCalledTimes(1)
  })

  it('reuses fresh cached metadata without another request', async () => {
    const { api, client, focus } = setup()

    client.setQueryData(itemQueryKey(1), { id: 1 })
    focus(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(api.item).not.toHaveBeenCalled()
  })

  it('lets an item page adopt an in-flight prefetch even after focus clears and prefetch is disposed', async () => {
    const { api, client, focus, prefetch } = setup()
    const result = deferred<Item>()

    api.item.mockReturnValue(result.promise)
    focus(1)
    await vi.advanceTimersByTimeAsync(400)
    const controller = new AbortController()
    const page = new Query<Item>({
      queryClient: client,
      abortSignal: controller.signal,
      queryKey: itemQueryKey(1),
      queryFn: ({ signal }) => api.item(1, signal),
      staleTime: ITEM_STALE_MS,
    })

    focus(null)
    prefetch.dispose()
    result.resolve({ id: 1 } as Item)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.data?.id).toBe(1)
    expect(api.item).toHaveBeenCalledTimes(1)
    expect(api.item.mock.calls[0][1]?.aborted).toBe(false)
    controller.abort()
  })

  it('opens a prefetched item immediately without requesting it again', async () => {
    const { api, client, focus } = setup()

    api.item.mockResolvedValue({ id: 1 } as Item)
    focus(1)
    await vi.advanceTimersByTimeAsync(400)
    focus(null)
    const controller = new AbortController()
    const page = new Query<Item>({
      queryClient: client,
      abortSignal: controller.signal,
      queryKey: itemQueryKey(1),
      queryFn: ({ signal }) => api.item(1, signal),
      staleTime: ITEM_STALE_MS,
    })

    expect(page.data?.id).toBe(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(api.item).toHaveBeenCalledTimes(1)
    controller.abort()
  })

  it('does not retry speculative failures or block the next focused card', async () => {
    const { api, focus, client } = setup()

    api.item.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ id: 2 } as Item)
    focus(1)
    await vi.advanceTimersByTimeAsync(400)
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.item).toHaveBeenCalledTimes(1)
    focus(2)
    await vi.advanceTimersByTimeAsync(400)
    expect(client.getQueryData<Item>(itemQueryKey(2))?.id).toBe(2)
  })
})
