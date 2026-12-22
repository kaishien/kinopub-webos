import { memo, useCallback } from 'react'
import type { ItemShort } from '@/services/api/api.types'
import { useServices } from '@/services/services'
import { link } from '@/app/routes'
import { widePosterUrl } from '@/shared/lib/format'
import { Card, MoreCard, POSTER, POSTER_BARE, POSTER_RANKED, POSTER_RANKED_BARE } from '@/shared/ui/card'
import { usePage } from '@/shared/ui/page'
import { Row, useRowItemFocus } from '@/shared/ui/row'

export interface ItemsRowProps {
  title: string
  items: ItemShort[]
  focusKey: string
  moreLink?: string
  onPress?: (item: ItemShort) => void
  onLongPress?: (item: ItemShort) => void
  progressOf?: (item: ItemShort) => number | undefined
  subtitleOf?: (item: ItemShort) => string | undefined
  /** Top-10: cards get their position as a big number. */
  ranked?: boolean
}

export const ItemsRow = memo(function ItemsRow({
  title,
  items,
  focusKey,
  moreLink,
  onPress,
  onLongPress,
  progressOf,
  subtitleOf,
  ranked,
}: ItemsRowProps) {
  const { hero } = usePage()
  const count = items.length + (moreLink ? 1 : 0)
  const renderItem = useCallback(
    (index: number, cellFocusKey: string) => {
      const item = items[index]

      if (!item) return <RowMoreCard index={index} to={moreLink!} focusKey={cellFocusKey} />

      return (
        <RowCard
          index={index}
          item={item}
          focusKey={cellFocusKey}
          caption={!hero}
          onPress={onPress}
          onLongPress={onLongPress}
          progress={progressOf?.(item)}
          subtitle={subtitleOf?.(item)}
          rank={ranked ? index + 1 : undefined}
        />
      )
    },
    [items, moreLink, hero, onPress, onLongPress, progressOf, subtitleOf, ranked],
  )
  const imageOf = useCallback((index: number) => items[index]?.posters.medium, [items])

  const metrics = ranked ? (hero ? POSTER_RANKED_BARE : POSTER_RANKED) : hero ? POSTER_BARE : POSTER

  return <Row title={title} focusKey={focusKey} count={count} item={metrics} renderItem={renderItem} imageOf={imageOf} />
})

const RowCard = memo(function RowCard({
  index,
  item,
  focusKey,
  caption,
  onPress,
  onLongPress,
  progress,
  subtitle,
  rank,
}: {
  index: number
  item: ItemShort
  focusKey: string
  caption: boolean
  onPress?: (item: ItemShort) => void
  onLongPress?: (item: ItemShort) => void
  progress?: number
  subtitle?: string
  rank?: number
}) {
  const { router, ui } = useServices()
  const notify = useRowItemFocus()

  return (
    <Card
      item={item}
      focusKey={focusKey}
      caption={caption}
      progress={progress}
      subtitle={subtitle}
      rank={rank}
      onLongPress={onLongPress}
      onPress={onPress ?? ((it) => router.navigate(link.item(it.id), { state: { preview: it } }))}
      onFocus={(it) => {
        notify(index)
        ui.focusItem(it, subtitle)
        ui.setBackdrop(widePosterUrl(it.id, it.posters))
      }}
      onBlur={ui.blurItem}
    />
  )
})

function RowMoreCard({ index, to, focusKey }: { index: number; to: string; focusKey: string }) {
  const { router } = useServices()
  const notify = useRowItemFocus()

  return <MoreCard focusKey={focusKey} onPress={() => router.navigate(to)} onFocus={() => notify(index)} />
}
