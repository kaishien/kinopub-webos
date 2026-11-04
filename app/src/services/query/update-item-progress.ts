import type { Item, Video } from '@/services/api/api.types'
import { itemQueryKey } from './item-query-key'
import type { AppQueryClient } from './query-client'

/** Keep cached resume points current without refetching signed playback URLs on every progress save. */
export function updateItemProgress(queryClient: AppQueryClient, itemId: number, videoId: number, time: number) {
  const update = (video: Video): Video => (video.id === videoId ? { ...video, watching: { ...video.watching, time } } : video)

  queryClient.setQueryData<Item>(
    itemQueryKey(itemId),
    (item) =>
      item && {
        ...item,
        videos: item.videos?.map(update),
        seasons: item.seasons?.map((season) => ({ ...season, episodes: season.episodes.map(update) })),
      },
  )
}
