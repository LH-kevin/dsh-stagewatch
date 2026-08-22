declare const brand: unique symbol

/**
 * Nominal brand: a string that is not interchangeable with other branded
 * strings. Casts from raw strings happen only inside model adapters
 * (`toX(raw)` functions), never in domain logic.
 */
export type Brand<T, B extends string> = T & { readonly [brand]: B }

export type SuggestionId = Brand<string, 'SuggestionId'>
export type WatchTaskId = Brand<string, 'WatchTaskId'>
export type WatchEventId = Brand<string, 'WatchEventId'>
export type NotificationId = Brand<string, 'NotificationId'>
export type SessionId = Brand<string, 'SessionId'>
export type TurnId = Brand<string, 'TurnId'>

/** Local, network-free ID source; deterministic tests inject a fixed generator. */
export type IdGenerator = () => string

/** Node standard UUID (crypto.randomUUID). No extra dependency. */
export function defaultIdGenerator(): string {
  return crypto.randomUUID()
}

// Branding constructors — used by model adapters at the persistence boundary.
export function suggestionId(value: string): SuggestionId {
  return value as SuggestionId
}
export function watchTaskId(value: string): WatchTaskId {
  return value as WatchTaskId
}
export function watchEventId(value: string): WatchEventId {
  return value as WatchEventId
}
export function notificationId(value: string): NotificationId {
  return value as NotificationId
}
export function sessionId(value: string): SessionId {
  return value as SessionId
}
export function turnId(value: string): TurnId {
  return value as TurnId
}
