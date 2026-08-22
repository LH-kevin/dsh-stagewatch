import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { parseWith, StageWatchConflictError, StageWatchNotFoundError } from '../errors'
import { isoNow } from '../clock'
import { notificationId, type NotificationId } from '../model/ids'
import {
  stageWatchNotificationSchema,
  toStageWatchNotification,
  type StageWatchNotification,
  type StageWatchNotificationInput,
  type StageWatchNotificationRecord,
} from '../model/notification'
import type { RepositoryDeps } from './map-error'
import { byCreatedAtAsc } from './shared'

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
