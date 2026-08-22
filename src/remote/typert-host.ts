import type { InvocationDescriptor, TypertCodec } from '@deepseek-ai/dsh-typert-protocol'
import type { z } from 'zod'
import {
  createWatchTaskRequestSchema,
  deleteWatchTaskResultSchema,
  getUnreadNotificationCountRequestSchema,
  listNotificationsRequestSchema,
  listWatchSuggestionsRequestSchema,
  listWatchSuggestionsResultSchema,
  listWatchTasksRequestSchema,
  notificationIdRequestSchema,
  notificationListResultSchema,
  notificationResultSchema,
  unreadNotificationCountResultSchema,
  watchTaskIdRequestSchema,
  watchTaskListResultSchema,
  watchTaskResultSchema,
} from './contract.js'

/**
 * Hand-written Typert host artifact (`exports["./typert"]`).
 *
 * The generator (`@deepseek-ai/dsh-typert-generator`) is a repository build
 * tool not published to npm; the artifact format is a documented contract
 * (see `dsh-message-feedback/lib/typert.host.js` as the shipped template), so
 * it is produced here in source and validated by the real loader/gateway in
 * tests and the runtime smoke.
 *
 * The service (`ctx.stagewatch`, a TypertRemoteService) and these invocation
 * descriptors together satisfy the Host Gateway: descriptors are resolved
 * from `ctx.typert.local`, the receiver is `ctx.stagewatch`, and
 * `validateBinding` accepts the `typertRemote` marker the service base sets.
 */

const HOST_PACKAGE = 'dsh-stagewatch'

function strictCodec(typeSymbol: string, schema: z.ZodType): TypertCodec {
  return { mode: 'strict', typeSymbol, schema }
}

interface MethodSpec {
  method: string
  requestSymbol: string
  requestSchema: z.ZodType
  resultSymbol: string
  resultSchema: z.ZodType
}

function invocation(spec: MethodSpec): InvocationDescriptor {
  return {
    id: `${HOST_PACKAGE}#stagewatch/${spec.method}`,
    service: 'stagewatch',
    namespace: 'stagewatch',
    method: spec.method,
    invocation: { kind: 'direct' },
    parameters: [
      {
        name: 'request',
        wire: 'request',
        source: 'json',
        codec: strictCodec(spec.requestSymbol, spec.requestSchema),
      },
    ],
    result: strictCodec(spec.resultSymbol, spec.resultSchema),
  }
}

const METHODS: readonly MethodSpec[] = [
  {
    method: 'listWatchSuggestions',
    requestSymbol: 'ListWatchSuggestionsRequest',
    requestSchema: listWatchSuggestionsRequestSchema,
    resultSymbol: 'ListWatchSuggestionsResult',
    resultSchema: listWatchSuggestionsResultSchema,
  },
  {
    method: 'getWatchTask',
    requestSymbol: 'WatchTaskIdRequest',
    requestSchema: watchTaskIdRequestSchema,
    resultSymbol: 'WatchTaskResult',
    resultSchema: watchTaskResultSchema,
  },
  {
    method: 'listWatchTasks',
    requestSymbol: 'ListWatchTasksRequest',
    requestSchema: listWatchTasksRequestSchema,
    resultSymbol: 'WatchTaskListResult',
    resultSchema: watchTaskListResultSchema,
  },
  {
    method: 'createWatchTask',
    requestSymbol: 'CreateWatchTaskRequest',
    requestSchema: createWatchTaskRequestSchema,
    resultSymbol: 'WatchTaskResult',
    resultSchema: watchTaskResultSchema,
  },
  {
    method: 'enableWatchTask',
    requestSymbol: 'WatchTaskIdRequest',
    requestSchema: watchTaskIdRequestSchema,
    resultSymbol: 'WatchTaskResult',
    resultSchema: watchTaskResultSchema,
  },
  {
    method: 'disableWatchTask',
    requestSymbol: 'WatchTaskIdRequest',
    requestSchema: watchTaskIdRequestSchema,
    resultSymbol: 'WatchTaskResult',
    resultSchema: watchTaskResultSchema,
  },
  {
    method: 'deleteWatchTask',
    requestSymbol: 'WatchTaskIdRequest',
    requestSchema: watchTaskIdRequestSchema,
    resultSymbol: 'DeleteWatchTaskResult',
    resultSchema: deleteWatchTaskResultSchema,
  },
  {
    method: 'listNotifications',
    requestSymbol: 'ListNotificationsRequest',
    requestSchema: listNotificationsRequestSchema,
    resultSymbol: 'NotificationListResult',
    resultSchema: notificationListResultSchema,
  },
  {
    method: 'getUnreadNotificationCount',
    requestSymbol: 'GetUnreadNotificationCountRequest',
    requestSchema: getUnreadNotificationCountRequestSchema,
    resultSymbol: 'UnreadNotificationCountResult',
    resultSchema: unreadNotificationCountResultSchema,
  },
  {
    method: 'acknowledgeNotification',
    requestSymbol: 'NotificationIdRequest',
    requestSchema: notificationIdRequestSchema,
    resultSymbol: 'NotificationResult',
    resultSchema: notificationResultSchema,
  },
]

export const STAGEWATCH_INVOCATIONS: readonly InvocationDescriptor[] = METHODS.map(invocation)

export const TYPERT = {
  package: HOST_PACKAGE,
  face: 'host',
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: STAGEWATCH_INVOCATIONS,
} as const
