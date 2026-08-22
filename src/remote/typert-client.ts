import type {
  RemoteResult,
  TypertRemoteContribution,
  TypertRemoteNamespaceMap,
} from '@deepseek-ai/dsh-typert-protocol'
import { STAGEWATCH_INVOCATIONS } from './typert-host.js'
import type {
  CreateWatchTaskRequest,
  DeleteWatchTaskResult,
  GetUnreadNotificationCountRequest,
  ListNotificationsRequest,
  ListWatchSuggestionsRequest,
  ListWatchSuggestionsResult,
  ListWatchTasksRequest,
  NotificationIdRequest,
  NotificationListResult,
  NotificationResult,
  UnreadNotificationCountResult,
  WatchTaskIdRequest,
  WatchTaskListResult,
  WatchTaskResult,
  WatchSuggestionView,
} from './contract.js'

/**
 * Client Remote contribution + type surface for `ctx.remote.stagewatch`.
 * Self-mounted by the plugin's browser half via `ctx.remote.$mount` (no
 * api-remotes assembly changes). The descriptors are shared with the host
 * artifact, so both codecs validate the same wire contract.
 */

export const STAGEWATCH_REMOTE: TypertRemoteContribution = {
  package: 'dsh-stagewatch',
  descriptors: STAGEWATCH_INVOCATIONS,
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespace$73746167657761746368 {
    listWatchSuggestions: (
      request: ListWatchSuggestionsRequest,
    ) => Promise<RemoteResult<ListWatchSuggestionsResult>>
    getWatchTask: (request: WatchTaskIdRequest) => Promise<RemoteResult<WatchTaskResult>>
    listWatchTasks: (request: ListWatchTasksRequest) => Promise<RemoteResult<WatchTaskListResult>>
    createWatchTask: (request: CreateWatchTaskRequest) => Promise<RemoteResult<WatchTaskResult>>
    enableWatchTask: (request: WatchTaskIdRequest) => Promise<RemoteResult<WatchTaskResult>>
    disableWatchTask: (request: WatchTaskIdRequest) => Promise<RemoteResult<WatchTaskResult>>
    deleteWatchTask: (
      request: WatchTaskIdRequest,
    ) => Promise<RemoteResult<DeleteWatchTaskResult>>
    listNotifications: (
      request: ListNotificationsRequest,
    ) => Promise<RemoteResult<NotificationListResult>>
    getUnreadNotificationCount: (
      request: GetUnreadNotificationCountRequest,
    ) => Promise<RemoteResult<UnreadNotificationCountResult>>
    acknowledgeNotification: (
      request: NotificationIdRequest,
    ) => Promise<RemoteResult<NotificationResult>>
  }
  interface TypertRemoteMap {
    'stagewatch/listWatchSuggestions': (
      request: ListWatchSuggestionsRequest,
    ) => Promise<RemoteResult<ListWatchSuggestionsResult>>
    'stagewatch/getWatchTask': (
      request: WatchTaskIdRequest,
    ) => Promise<RemoteResult<WatchTaskResult>>
    'stagewatch/listWatchTasks': (
      request: ListWatchTasksRequest,
    ) => Promise<RemoteResult<WatchTaskListResult>>
    'stagewatch/createWatchTask': (
      request: CreateWatchTaskRequest,
    ) => Promise<RemoteResult<WatchTaskResult>>
    'stagewatch/enableWatchTask': (
      request: WatchTaskIdRequest,
    ) => Promise<RemoteResult<WatchTaskResult>>
    'stagewatch/disableWatchTask': (
      request: WatchTaskIdRequest,
    ) => Promise<RemoteResult<WatchTaskResult>>
    'stagewatch/deleteWatchTask': (
      request: WatchTaskIdRequest,
    ) => Promise<RemoteResult<DeleteWatchTaskResult>>
    'stagewatch/listNotifications': (
      request: ListNotificationsRequest,
    ) => Promise<RemoteResult<NotificationListResult>>
    'stagewatch/getUnreadNotificationCount': (
      request: GetUnreadNotificationCountRequest,
    ) => Promise<RemoteResult<UnreadNotificationCountResult>>
    'stagewatch/acknowledgeNotification': (
      request: NotificationIdRequest,
    ) => Promise<RemoteResult<NotificationResult>>
  }
  interface TypertRemoteNamespaceMap {
    stagewatch: TypertRemoteNamespace$73746167657761746368
  }
}

export type StagewatchRemoteNamespace = TypertRemoteNamespaceMap['stagewatch']

export type StagewatchRemoteClient = {
  listWatchSuggestions(
    request: ListWatchSuggestionsRequest,
  ): Promise<RemoteResult<WatchSuggestionView[]>>
}
