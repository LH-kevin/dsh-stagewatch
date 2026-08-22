import {
  sessionId,
  suggestionId,
  turnId,
  watchTaskId,
  type IdGenerator,
  type WatchSuggestionInput,
  type WatchTaskInput,
  type WatchTarget,
  type WatchSnapshot,
  type WatchEventType,
} from '../src/model'
import type { Clock } from '../src/clock'
import { Session } from '@deepseek-ai/dsh-session'

let sessionCounter = 0

/** A detached real Session (no store) with a unique id. */
export function makeSession(): Session {
  sessionCounter += 1
  return Session.create(`test-session-${sessionCounter}` as never)
}

export const prTarget: WatchTarget = {
  kind: 'github_pull_request',
  repository: { owner: 'BerriAI', repo: 'litellm' },
  number: 37677,
}

export const issueTarget: WatchTarget = {
  kind: 'github_issue',
  repository: { owner: 'BerriAI', repo: 'litellm' },
  number: 37269,
}

export const SESSION_1 = sessionId('session-1')
export const TURN_1 = turnId('turn-1')
export const SUGGESTION_1 = suggestionId('suggestion-1')
export const TASK_1 = watchTaskId('task-1')

export function suggestionInput(overrides: Partial<WatchSuggestionInput> = {}): WatchSuggestionInput {
  return {
    provider: 'github',
    target: prTarget,
    reason: '存在同范围竞争 PR，等待关闭或合并',
    suggestedConditions: [{ category: 'competing_pr' }],
    suggestedIntervalMinutes: 60,
    originatingSessionId: SESSION_1,
    originatingTurnId: TURN_1,
    ...overrides,
  }
}

export function taskInput(overrides: Partial<WatchTaskInput> = {}): WatchTaskInput {
  return {
    provider: 'github',
    target: prTarget,
    conditions: [{ category: 'waiting_for_merge' }],
    intervalMinutes: 60,
    suggestionId: SUGGESTION_1,
    originatingSessionId: SESSION_1,
    originatingTurnId: TURN_1,
    ...overrides,
  }
}

export function prSnapshot(overrides: Partial<Extract<WatchSnapshot, { kind: 'pull_request' }>> = {}): WatchSnapshot {
  return {
    kind: 'pull_request',
    state: 'open',
    merged: false,
    draft: true,
    updatedAt: '2026-01-02T03:04:05.000Z',
    reviewState: null,
    checkState: 'pending',
    latestRelevantComment: null,
    ...overrides,
  }
}

export function issueSnapshot(overrides: Partial<Extract<WatchSnapshot, { kind: 'issue' }>> = {}): WatchSnapshot {
  return {
    kind: 'issue',
    state: 'open',
    updatedAt: '2026-01-02T03:04:05.000Z',
    labels: ['bug', 'agent'],
    assignees: ['alice'],
    latestRelevantComment: null,
    linkedPullRequests: [],
    ...overrides,
  }
}

export function prEventInput(type: WatchEventType, dedupeKey: string) {
  return {
    taskId: TASK_1,
    type,
    dedupeKey,
    previous: null,
    current: prSnapshot(),
  }
}

/** Deterministic clock; advance manually for sequence-sensitive assertions. */
export function fixedClockAt(iso: string): { clock: Clock; advance(ms: number): void } {
  let value = Date.parse(iso)
  return {
    clock: () => new Date(value),
    advance(ms: number) {
      value += ms
    },
  }
}

/** Deterministic sequential id generator (replaces crypto.randomUUID in tests). */
export function sequentialIdGen(prefix = 'id'): { idGen: IdGenerator; next(): string } {
  let counter = 0
  const next = () => `${prefix}-${counter++}`
  return { idGen: next, next }
}
