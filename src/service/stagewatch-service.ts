import { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { StageWatchStore } from '../storage/stagewatch-store.js'
import {
  StageWatchConflictError,
  StageWatchNotFoundError,
  StageWatchSchemaVersionError,
  StageWatchStorageError,
  StageWatchValidationError,
} from '../errors.js'
import { suggestionId, type SessionId, type WatchTaskId } from '../model/ids.js'
import { sessionId, watchTaskId } from '../model/ids.js'
import type { Clock } from '../clock.js'
import { systemClock } from '../clock.js'
import type { IdGenerator } from '../model/ids.js'
import { defaultIdGenerator } from '../model/ids.js'
import {
  createWatchTaskRequestSchema,
  getUnreadNotificationCountRequestSchema,
  listNotificationsRequestSchema,
  listWatchSuggestionsRequestSchema,
  listWatchTasksRequestSchema,
  notificationIdRequestSchema,
  parseRpcRequest,
  rpcErr,
  rpcOk,
  toNotificationView,
  toSuggestionView,
  toTaskView,
  watchTaskIdRequestSchema,
  type RpcResult,
  type WatchNotificationView,
  type WatchSuggestionView,
  type WatchTaskView,
} from '../remote/contract.js'
import { notificationId } from '../model/ids.js'
import { taskInputFromSuggestion } from './task-from-suggestion.js'
import type { WatchTask } from '../model/task.js'

/**
 * Scheduler integration port (P2.5). The service persists the durable fact and
 * then notifies the scheduler; the scheduler owns timers/generations.
 * The RPC NEVER awaits a GitHub fetch — authorization and remote availability
 * are independent facts.
 */
export interface StageWatchSchedulerPort {
  arm(task: WatchTask): void
  cancel(taskId: WatchTaskId): void
  dispose(): void
}

const NOOP_SCHEDULER: StageWatchSchedulerPort = {
  arm: () => {},
  cancel: () => {},
  dispose: () => {},
}

/**
 * StageWatchService — the server-authoritative management face.
 *
 * Trust boundary (P2.3):
 *   - `createWatchTask` accepts ONLY a suggestionId; every other WatchTask
 *     field (target, conditions, session/turn origin, interval, enabled,
 *     timestamps, ids) is derived from the persisted suggestion + server
 *     runtime. A tampered client cannot forge a task.
 *   - RPC results carry a closed StagewatchRpcCode set; raw storage
 *     exceptions never reach the client (mapped to `storage-failure`).
 *
 * Idempotency: one suggestion ⇒ at most one task. Creation is serialized
 * per suggestionId (in-process queue), and a persistence-level duplicate is
 * reconciled by returning the existing task — so sequential retries, RPC
 * retries, page refreshes, and concurrent calls all yield the same task.
 */
export class StageWatchService extends TypertRemoteService {
  private readonly creationQueues = new Map<string, Promise<WatchTask>>()
  private readonly deps: { clock: Clock; idGen: IdGenerator }

  constructor(
    ctx: Context,
    readonly store: StageWatchStore,
    deps?: { clock?: Clock; idGen?: IdGenerator },
    private readonly scheduler: StageWatchSchedulerPort = NOOP_SCHEDULER,
  ) {
    super(ctx, 'stagewatch')
    this.deps = { clock: deps?.clock ?? systemClock, idGen: deps?.idGen ?? defaultIdGenerator }
  }

  // ── suggestions ───────────────────────────────────────────────────────────

  /** Suggestions for exactly one (session, turn) — the UI query contract. */
  @Remote('listWatchSuggestions')
  listWatchSuggestions(request: unknown): Promise<RpcResult<WatchSuggestionView[]>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(listWatchSuggestionsRequestSchema, request)
      const suggestions = this.store.suggestions
        .list()
        .filter(
          (s) =>
            s.originatingSessionId === parsed.sessionId &&
            s.originatingTurnId === parsed.turn,
        )
        .map(toSuggestionView)
      return rpcOk(suggestions)
    })
  }

  // ── tasks ─────────────────────────────────────────────────────────────────

  @Remote('getWatchTask')
  getWatchTask(request: unknown): Promise<RpcResult<WatchTaskView>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(watchTaskIdRequestSchema, request)
      const task = this.store.tasks.get(watchTaskId(parsed.taskId))
      if (task === undefined) {
        return rpcErr('task-not-found', `watch task not found: ${parsed.taskId}`)
      }
      return rpcOk(toTaskView(task))
    })
  }

  @Remote('listWatchTasks')
  listWatchTasks(request: unknown): Promise<RpcResult<WatchTaskView[]>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(listWatchTasksRequestSchema, request)
      const tasks = this.store.tasks.list()
      const filtered =
        parsed.sessionId === undefined
          ? tasks
          : tasks.filter((t) => t.originatingSessionId === parsed.sessionId)
      return rpcOk(filtered.map(toTaskView))
    })
  }

  /**
   * Create exactly one WatchTask from a persisted WatchSuggestion.
   * Server-authoritative + idempotent. The task is armed after the durable
   * create; the RPC never waits for a GitHub fetch (the initial baseline
   * check runs in the background).
   */
  @Remote('createWatchTask')
  createWatchTask(request: unknown): Promise<RpcResult<WatchTaskView>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(createWatchTaskRequestSchema, request)
      const suggestionIdValue = suggestionId(parsed.suggestionId)
      const suggestion = this.store.suggestions.get(suggestionIdValue)
      if (suggestion === undefined) {
        return rpcErr('suggestion-not-found', `suggestion not found: ${parsed.suggestionId}`)
      }
      const queue = this.enqueueCreate(suggestionIdValue)
      const task = await queue
      this.scheduler.arm(task)
      return rpcOk(toTaskView(task))
    })
  }

  /**
   * Enable (or re-enable). Re-enable establishes a FRESH baseline: the last
   * successful snapshot is cleared so changes that happened while disabled
   * are never backfilled, then the task is armed with an initial check.
   * (P2.5 frozen semantics; the durable patch stays within P2.2 fields.)
   */
  @Remote('enableWatchTask')
  enableWatchTask(request: unknown): Promise<RpcResult<WatchTaskView>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(watchTaskIdRequestSchema, request)
      const id = watchTaskId(parsed.taskId)
      const current = this.store.tasks.get(id)
      if (current === undefined) {
        return rpcErr('task-not-found', `watch task not found: ${parsed.taskId}`)
      }
      if (current.enabled) {
        return rpcOk(toTaskView(current))
      }
      try {
        const task = await this.store.tasks.update(id, {
          enabled: true,
          lastSuccessfulSnapshot: null,
        })
        this.scheduler.arm(task)
        return rpcOk(toTaskView(task))
      } catch (error) {
        return this.mapMutationError(error, 'task-not-found')
      }
    })
  }

  /**
   * Disable: persist the durable flag, then cancel the timer and invalidate
   * the execution generation so an in-flight check cannot commit (failsafe:
   * the generation guard prevents writes even if cancellation were to fail).
   */
  @Remote('disableWatchTask')
  disableWatchTask(request: unknown): Promise<RpcResult<WatchTaskView>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(watchTaskIdRequestSchema, request)
      try {
        const task = await this.store.tasks.disable(watchTaskId(parsed.taskId))
        this.scheduler.cancel(task.id)
        return rpcOk(toTaskView(task))
      } catch (error) {
        return this.mapMutationError(error, 'task-not-found')
      }
    })
  }

  @Remote('deleteWatchTask')
  deleteWatchTask(request: unknown): Promise<RpcResult<{ deleted: boolean }>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(watchTaskIdRequestSchema, request)
      const id = watchTaskId(parsed.taskId)
      try {
        // Cancel first (local); delete must succeed even if cancellation were
        // to fail — the generation guard already blocks old in-flight writes.
        this.scheduler.cancel(id)
        const deleted = await this.store.tasks.delete(id)
        return rpcOk({ deleted })
      } catch (error) {
        return this.mapMutationError(error, 'task-not-found')
      }
    })
  }

  // ── notifications (P2.6) ───────────────────────────────────────────────────

  /**
   * Newest-first page of durable notifications (`createdAt DESC, id DESC`).
   * Server-authoritative; the client never submits summaries or timestamps.
   */
  @Remote('listNotifications')
  listNotifications(request: unknown): Promise<RpcResult<WatchNotificationView[]>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(listNotificationsRequestSchema, request)
      const limit = parsed.limit ?? 50
      const sorted = [...this.store.notifications.list()].sort((a, b) => {
        if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1
        return a.id < b.id ? 1 : -1
      })
      return rpcOk(sorted.slice(0, limit).map(toNotificationView))
    })
  }

  /** Server-authoritative unread count over ALL durable notifications. */
  @Remote('getUnreadNotificationCount')
  getUnreadNotificationCount(request: unknown): Promise<RpcResult<{ count: number }>> {
    return this.run(async () => {
      parseRpcRequest(getUnreadNotificationCountRequestSchema, request)
      return rpcOk({ count: this.store.notifications.listUnread().length })
    })
  }

  /**
   * Idempotent acknowledge. The client submits ONLY `{notificationId}`; the
   * server stamps `acknowledgedAt` with its own Clock. An unknown id is a
   * closed-code `notification-not-found`, never a raw storage leak.
   */
  @Remote('acknowledgeNotification')
  acknowledgeNotification(request: unknown): Promise<RpcResult<WatchNotificationView>> {
    return this.run(async () => {
      const parsed = parseRpcRequest(notificationIdRequestSchema, request)
      try {
        const notification = await this.store.notifications.acknowledge(
          notificationId(parsed.notificationId),
        )
        return rpcOk(toNotificationView(notification))
      } catch (error) {
        if (error instanceof StageWatchNotFoundError) {
          return rpcErr('notification-not-found', `notification not found: ${parsed.notificationId}`)
        }
        throw error
      }
    })
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** Serialize creation per suggestionId so concurrent calls yield one task. */
  private enqueueCreate(
    suggestionIdValue: ReturnType<typeof suggestionId>,
  ): Promise<WatchTask> {
    const existing = this.creationQueues.get(suggestionIdValue)
    if (existing !== undefined) return existing
    const task = this.createTaskOnce(suggestionIdValue).finally(() => {
      this.creationQueues.delete(suggestionIdValue)
    })
    this.creationQueues.set(suggestionIdValue, task)
    return task
  }

  private async createTaskOnce(
    suggestionIdValue: ReturnType<typeof suggestionId>,
  ): Promise<WatchTask> {
    const suggestion = this.store.suggestions.get(suggestionIdValue)
    if (suggestion === undefined) {
      throw rpcErr('suggestion-not-found', `suggestion not found: ${suggestionIdValue}`)
    }
    const existing = this.store.tasks.findBySuggestionId(suggestionIdValue)
    if (existing !== undefined) return existing
    try {
      return await this.store.tasks.create(taskInputFromSuggestion(suggestion))
    } catch (error) {
      // Race loser: the persistence-level one-task-per-suggestion guard fired.
      if (error instanceof StageWatchConflictError) {
        const winner = this.store.tasks.findBySuggestionId(suggestionIdValue)
        if (winner !== undefined) return winner
      }
      throw error
    }
  }

  private mapMutationError(error: unknown, notFoundCode: 'task-not-found'): never {
    if (error instanceof StageWatchNotFoundError) throw rpcErr(notFoundCode, error.message)
    throw error
  }

  /** Translate every non-RpcResult failure into the closed RPC error set. */
  private async run<T>(body: () => Promise<RpcResult<T>>): Promise<RpcResult<T>> {
    try {
      return await body()
    } catch (error) {
      if (isRpcResult(error)) return error as RpcResult<T>
      return rpcErr('storage-failure', this.safeMessage(error))
    }
  }

  private safeMessage(error: unknown): string {
    if (
      error instanceof StageWatchValidationError ||
      error instanceof StageWatchSchemaVersionError ||
      error instanceof StageWatchStorageError ||
      error instanceof StageWatchConflictError ||
      error instanceof StageWatchNotFoundError
    ) {
      return `stagewatch operation failed: ${error.message}`
    }
    return 'stagewatch operation failed'
  }
}

function isRpcResult(value: unknown): value is RpcResult<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'ok' in value &&
    typeof (value as { ok?: unknown }).ok === 'boolean'
  )
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** StageWatch management face (TypertRemoteService; endpoints claimed via @Remote). */
    stagewatch: StageWatchService
  }
}

/** Bind service + session identity helpers used by RPC tests and the plugin. */
export function watchSessionId(value: string): SessionId {
  return sessionId(value)
}

export function watchTaskIdFromString(value: string): WatchTaskId {
  return watchTaskId(value)
}
