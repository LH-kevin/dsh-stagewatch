import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { parseWith, StageWatchConflictError, StageWatchNotFoundError } from '../errors.js'
import { isoNow } from '../clock.js'
import {
  notificationId,
  type NotificationId,
  type WatchEventId,
} from '../model/ids.js'
import {
  stageWatchNotificationSchema,
  toStageWatchNotification,
  type StageWatchNotification,
  type StageWatchNotificationInput,
  type StageWatchNotificationRecord,
} from '../model/notification.js'
import type { RepositoryDeps } from './map-error.js'
import { byCreatedAtAsc } from './shared.js'

/**
 * NotificationRepository — durable notification records. Surfacing (badge /
 * unread list / acknowledge UI) is P2.6; this layer owns persistence.
 */
export class NotificationRepository {
  constructor(
    private readonly table: KvTable<NotificationId, StageWatchNotificationRecord>,
    private readonly deps: RepositoryDeps,
  ) {}

  async create(input: StageWatchNotificationInput): Promise<StageWatchNotification> {
    const notification: StageWatchNotification = {
      id: notificationId(this.deps.idGen()),
      ...input,
      createdAt: isoNow(this.deps.clock),
      acknowledgedAt: null,
    }
    const record: StageWatchNotificationRecord = { ...notification }
    parseWith(stageWatchNotificationSchema, record, 'stagewatch notification')
    if (this.table.get(notification.id) !== undefined) {
      throw new StageWatchConflictError(`notification id already exists: ${notification.id}`)
    }
    await this.table.put(notification.id, record)
    return notification
  }

  get(id: NotificationId): StageWatchNotification | undefined {
    const record = this.table.get(id)
    return record === undefined ? undefined : toStageWatchNotification(record)
  }

  /** Lookup by the source WatchEvent (one-notification-per-event). */
  findByEventId(eventId: WatchEventId): StageWatchNotification | undefined {
    for (const [, record] of this.table.entries()) {
      if (record.eventId === eventId) return toStageWatchNotification(record)
    }
    return undefined
  }

  /**
   * Create-or-get with a deterministic id (P2.6): one durable WatchEvent ⇒ at
   * most one Notification. Concurrent materializations of the same event
   * either hit the id check, the event lookup, or overwrite the same logical
   * record — the result is always one notification.
   */
  async createOrGet(
    id: NotificationId,
    input: StageWatchNotificationInput,
  ): Promise<StageWatchNotification> {
    const existing = this.table.get(id)
    if (existing !== undefined) return toStageWatchNotification(existing)
    const byEvent = this.findByEventId(input.eventId)
    if (byEvent !== undefined) return byEvent
    const notification: StageWatchNotification = {
      id,
      ...input,
      createdAt: isoNow(this.deps.clock),
      acknowledgedAt: null,
    }
    const record: StageWatchNotificationRecord = { ...notification }
    parseWith(stageWatchNotificationSchema, record, 'stagewatch notification')
    await this.table.put(id, record)
    return notification
  }

  list(): StageWatchNotification[] {
    return [...this.table.entries()]
      .map(([, record]) => toStageWatchNotification(record))
      .sort(byCreatedAtAsc)
  }

  listUnread(): StageWatchNotification[] {
    return this.list().filter((notification) => notification.acknowledgedAt === null)
  }

  /** Idempotent: acknowledging an already-acknowledged record returns it unchanged. */
  async acknowledge(id: NotificationId): Promise<StageWatchNotification> {
    const current = this.table.get(id)
    if (current === undefined) {
      throw new StageWatchNotFoundError(`notification not found: ${id}`)
    }
    if (current.acknowledgedAt !== null) {
      return toStageWatchNotification(current)
    }
    const next: StageWatchNotificationRecord = {
      ...current,
      acknowledgedAt: isoNow(this.deps.clock),
    }
    parseWith(stageWatchNotificationSchema, next, 'stagewatch notification')
    await this.table.put(id, next)
    return toStageWatchNotification(next)
  }
}
