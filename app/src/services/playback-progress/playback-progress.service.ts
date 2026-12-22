import { makeAutoObservable, observable, reaction, runInAction } from 'mobx'
import type { ApiService } from '@/services/api/api.service'
import type { ItemShort, Video } from '@/services/api/api.types'
import type { AuthService } from '@/services/auth/auth.service'
import type { StorageService } from '@/services/storage/storage.service'
import { resumePoint } from '@/shared/lib/resume-point'

const STORAGE_KEY = 'playback-progress'
const ACCOUNT_KEY = 'playback-progress-account'
const RECENT_KEY = 'playback-progress-recent'
const LIMIT = 200

interface Position {
  account: string
  itemId: number
  videoId: number
  videoNumber: number
  season?: number
  time: number
  revision?: number
  recordedAt?: number
  duration?: number
}

interface RecentPosition extends Position {
  preview?: ItemShort
  completed: boolean
}

type ProgressVideo = Pick<Video, 'id' | 'number'> & Partial<Pick<Video, 'duration'>>
type ProgressAuth = Pick<AuthService, 'status' | 'user'>
type ProgressApi = Pick<ApiService, 'markTime' | 'user'>
export class PlaybackProgressService {
  private readonly pending = observable.map<string, Position>([], { deep: false })
  private readonly recent = observable.map<string, RecentPosition>([], { deep: false })
  private revision = 0
  private rememberedAccount: string | null
  private verifiedAccount: string | null = null
  private authVersion = 0
  private controller = new AbortController()
  private sending: Promise<void> | null = null
  private requested = false
  private activeRequest: { account: string; itemId: number; done: Promise<unknown> } | null = null
  private readonly clearing = new Map<string, Promise<void>>()
  private disposed = false
  private readonly stopAuth: () => void

  constructor(
    private readonly storage: StorageService,
    private readonly api: ProgressApi,
    private readonly auth: ProgressAuth,
    private readonly onSynced?: (itemId: number, videoId: number, time: number) => void,
  ) {
    const saved = storage.get<unknown>(STORAGE_KEY, [])
    const account = storage.get<unknown>(ACCOUNT_KEY, null)

    this.rememberedAccount = typeof account === 'string' ? account : null
    if (Array.isArray(saved)) {
      for (const position of saved.slice(-LIMIT)) {
        if (validPosition(position)) this.pending.set(key(position.account, position.itemId, position.videoId), position)
      }
    }

    const recent = storage.get<unknown>(RECENT_KEY, [])

    if (Array.isArray(recent)) {
      for (const position of recent.slice(-LIMIT)) {
        if (validPosition(position) && typeof (position as RecentPosition).completed === 'boolean') {
          this.recent.set(itemKey(position.account, position.itemId), position as RecentPosition)
        }
      }
    }

    for (const position of [...this.recent.values(), ...this.pending.values()]) {
      this.revision = Math.max(this.revision, position.revision ?? 0)
    }

    // Frequent updates are already durable in pending; restore only updates newer than the explicit start.
    const explicitItems = new Set(this.recent.keys())

    for (const position of this.pending.values()) {
      const id = itemKey(position.account, position.itemId)
      const selected = this.recent.get(id)

      if (
        !explicitItems.has(id) ||
        !selected ||
        (selected.videoId === position.videoId && (position.revision ?? 0) > (selected.revision ?? 0))
      ) {
        this.setRecent({ ...position, completed: selected?.completed ?? false })
      }
    }

    makeAutoObservable<
      this,
      | 'storage'
      | 'api'
      | 'auth'
      | 'pending'
      | 'recent'
      | 'revision'
      | 'authVersion'
      | 'controller'
      | 'sending'
      | 'requested'
      | 'disposed'
      | 'stopAuth'
      | 'onSynced'
      | 'activeRequest'
      | 'clearing'
    >(
      this,
      {
        storage: false,
        api: false,
        auth: false,
        pending: false,
        recent: false,
        revision: false,
        authVersion: false,
        controller: false,
        onSynced: false,
        activeRequest: false,
        clearing: false,
        sending: false,
        requested: false,
        disposed: false,
        stopAuth: false,
      },
      { autoBind: true },
    )
    this.stopAuth = reaction(
      () => [auth.status, auth.user?.username] as const,
      ([status, username]) => {
        this.authVersion++
        this.controller.abort()
        this.controller = new AbortController()
        this.verifiedAccount = status === 'ready' && username ? username : null
        if (status === 'pairing') {
          this.rememberedAccount = null
          storage.remove(ACCOUNT_KEY)
        } else if (this.verifiedAccount) this.rememberAccount(this.verifiedAccount)
        if (status === 'ready') void this.flush()
      },
      { fireImmediately: true },
    )
    window.addEventListener('online', this.onOnline)
  }

  private get account(): string | null {
    if (this.auth.status !== 'ready') return null

    return this.auth.user?.username || this.verifiedAccount || (this.storage.get('tokens', null) ? this.rememberedAccount : null)
  }

  record(itemId: number, video: ProgressVideo, time: number, season?: number, sync = true) {
    const account = this.account
    const position = {
      account,
      itemId,
      videoId: video.id,
      videoNumber: video.number,
      time,
      season,
      revision: ++this.revision,
      recordedAt: Date.now(),
      duration: video.duration,
    }

    if (this.disposed || !validPosition(position)) return

    const id = key(position.account, itemId, video.id)

    this.pending.delete(id)
    this.pending.set(id, position)
    while (this.pending.size > LIMIT) this.pending.delete(this.pending.keys().next().value!)
    const selected = this.recent.get(itemKey(position.account, itemId))

    if (!selected || selected.videoId === video.id) this.setRecent({ ...position, completed: selected?.completed ?? false })

    this.persist()
    if (sync) this.persistRecent()
    if (sync) void this.flush()
  }

  start(itemId: number, video: ProgressVideo, time: number, season?: number, item?: ItemShort) {
    const position = {
      account: this.account,
      itemId,
      videoId: video.id,
      videoNumber: video.number,
      time,
      season,
      revision: ++this.revision,
    }

    if (this.disposed || !validPosition(position)) return

    // Keep only card data. An Item also contains signed streams for every episode.
    const preview = item && {
      id: item.id,
      title: item.title,
      type: item.type,
      subtype: item.subtype,
      year: item.year,
      posters: item.posters,
    }

    this.setRecent({ ...position, completed: false, preview })
    this.persistRecent()
  }

  get recentViews() {
    const account = this.account

    return [...this.recent.values()].filter(
      (p): p is RecentPosition & { recordedAt: number } => p.account === account && p.recordedAt !== undefined,
    )
  }

  lastPlayed(itemId: number): { videoId: number; time: number; completed: boolean } | undefined {
    const account = this.account
    const position = account ? this.recent.get(itemKey(account, itemId)) : undefined

    return position && { videoId: position.videoId, time: position.time, completed: position.completed }
  }

  complete(itemId: number, videoId: number) {
    const account = this.account
    const position = account ? this.recent.get(itemKey(account, itemId)) : undefined

    if (this.disposed || !position || position.videoId !== videoId) return

    this.setRecent({ ...position, completed: true, recordedAt: Date.now() })
    this.persistRecent()
  }

  resume(itemId: number, video: Video, fallback = resumePoint(video)): number {
    const account = this.account

    if (!account) return fallback

    const selected = this.recent.get(itemKey(account, itemId))

    if (selected?.videoId === video.id) {
      if (selected.completed) return 0
      // Legacy builds saved a transient first frame over a valid server position. Keep deliberate zero seeks.
      if (!selected.recordedAt && selected.time > 0 && selected.time <= 0.5 && fallback > 60) return fallback

      return selected.time
    }
    if (video.watched === 1) return fallback

    return this.pending.get(key(account, itemId, video.id))?.time ?? fallback
  }

  flush(): Promise<void> {
    if (this.disposed || this.auth.status !== 'ready' || navigator.onLine === false || !this.pending.size) return Promise.resolve()
    if (this.sending) {
      this.requested = true

      return this.sending
    }

    this.requested = false
    this.sending = this.sendPending().finally(() => {
      this.sending = null
      if (this.requested) {
        this.requested = false

        return this.flush()
      }
    })

    return this.sending
  }

  private async sendPending() {
    const version = this.authVersion
    let account = this.verifiedAccount

    if (!account) {
      // A ready-but-offline session has cached credentials, not a confirmed account identity.
      try {
        const user = await this.api.user(this.controller.signal)

        if (this.disposed || version !== this.authVersion || this.auth.status !== 'ready' || !user?.username) return

        account = user.username
        this.verifiedAccount = account
        this.rememberAccount(account)
      } catch {
        return
      }
    }

    const batch = [...this.pending.entries()].filter(([, position]) => position.account === account)

    for (const [id, position] of batch) {
      if (this.disposed || version !== this.authVersion || this.auth.status !== 'ready' || navigator.onLine === false) return
      if (this.pending.get(id) !== position || this.clearing.has(itemKey(account, position.itemId))) continue

      const request = {
        account,
        itemId: position.itemId,
        done: this.api.markTime(position.itemId, position.time, position.videoNumber, position.season, this.controller.signal),
      }

      this.activeRequest = request
      try {
        await request.done
      } catch {
        return
      } finally {
        if (this.activeRequest === request) this.activeRequest = null
      }

      if (this.disposed || version !== this.authVersion || this.auth.status !== 'ready') return

      // A late acknowledgement must never erase a newer local position for this video.
      if (this.pending.get(id) === position && !this.clearing.has(itemKey(account, position.itemId))) {
        runInAction(() => {
          this.onSynced?.(position.itemId, position.videoId, position.time)
          this.pending.delete(id)
          this.persist()
          this.persistRecent()
        })
      }
    }
  }

  /** Clear server history only after an older save for this item has settled; retain the journal on failure. */
  discard(itemId: number, clear: (signal: AbortSignal) => Promise<unknown>): Promise<void> {
    const account = this.account

    if (!account || this.disposed) return Promise.reject(new DOMException('Aborted', 'AbortError'))

    const id = itemKey(account, itemId)
    const existing = this.clearing.get(id)

    if (existing) return existing

    const operation = this.clearPending(account, itemId, clear).finally(() => this.clearing.delete(id))

    this.clearing.set(id, operation)

    return operation
  }

  private async clearPending(account: string, itemId: number, clear: (signal: AbortSignal) => Promise<unknown>) {
    const version = this.authVersion
    const active = this.activeRequest

    // Yield even without an active request so discard installs the sync block before proceeding.
    await (active?.account === account && active.itemId === itemId ? active.done.catch(() => {}) : Promise.resolve())
    if (this.disposed || version !== this.authVersion || this.account !== account) throw new DOMException('Aborted', 'AbortError')

    await clear(this.controller.signal)
    runInAction(() => {
      for (const [id, position] of this.pending) {
        if (position.account === account && position.itemId === itemId) this.pending.delete(id)
      }

      this.recent.delete(itemKey(account, itemId))

      this.persist()
      this.persistRecent()
    })
  }

  dispose() {
    this.disposed = true
    this.controller.abort()
    this.stopAuth()
    window.removeEventListener('online', this.onOnline)
  }

  private onOnline() {
    void this.flush()
  }

  private rememberAccount(account: string) {
    this.rememberedAccount = account
    this.storage.set(ACCOUNT_KEY, account)
  }

  private persist() {
    this.storage.set(STORAGE_KEY, [...this.pending.values()])
  }

  private setRecent(position: RecentPosition) {
    const id = itemKey(position.account, position.itemId)
    const preview = position.preview ?? this.recent.get(id)?.preview

    this.recent.delete(id)
    this.recent.set(id, { ...position, preview })
    while (this.recent.size > LIMIT) this.recent.delete(this.recent.keys().next().value!)
  }

  private persistRecent() {
    this.storage.set(RECENT_KEY, [...this.recent.values()])
  }
}

function itemKey(account: string, itemId: number): string {
  return JSON.stringify([account, itemId])
}

function key(account: string, itemId: number, videoId: number): string {
  return JSON.stringify([account, itemId, videoId])
}

function validPosition(value: unknown): value is Position {
  if (!value || typeof value !== 'object') return false

  const p = value as Partial<Position>

  return (
    typeof p.account === 'string' &&
    p.account.length > 0 &&
    Number.isSafeInteger(p.itemId) &&
    p.itemId! > 0 &&
    Number.isSafeInteger(p.videoId) &&
    p.videoId! > 0 &&
    Number.isSafeInteger(p.videoNumber) &&
    p.videoNumber! >= 0 &&
    (p.season === undefined || (Number.isSafeInteger(p.season) && p.season >= 0)) &&
    typeof p.time === 'number' &&
    Number.isFinite(p.time) &&
    p.time >= 0 &&
    (p.recordedAt === undefined || (Number.isFinite(p.recordedAt) && p.recordedAt > 0)) &&
    (p.revision === undefined || (Number.isSafeInteger(p.revision) && p.revision >= 0))
  )
}
