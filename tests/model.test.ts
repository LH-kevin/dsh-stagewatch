import { describe, expect, it } from 'vitest'
import {
  watchTargetSchema,
  watchTaskSchema,
  watchConditionSchema,
  watchSuggestionSchema,
  watchSnapshotSchema,
  sortedUnique,
  sortedUniqueLinkedPullRequests,
  MIN_WATCH_INTERVAL_MINUTES,
} from '../src/model'
import { suggestionInput, taskInput, prSnapshot, issueSnapshot } from './fixtures'

describe('WatchTarget validation', () => {
  it('accepts a valid PR target', () => {
    const target = { kind: 'github_pull_request', repository: { owner: 'a', repo: 'b' }, number: 1 }
    expect(watchTargetSchema.safeParse(target).success).toBe(true)
  })

  it('accepts a valid Issue target', () => {
    const target = { kind: 'github_issue', repository: { owner: 'a', repo: 'b' }, number: 1 }
    expect(watchTargetSchema.safeParse(target).success).toBe(true)
  })

  it('rejects number 0', () => {
    const target = { kind: 'github_pull_request', repository: { owner: 'a', repo: 'b' }, number: 0 }
    expect(watchTargetSchema.safeParse(target).success).toBe(false)
  })

  it('rejects a negative number', () => {
    const target = { kind: 'github_issue', repository: { owner: 'a', repo: 'b' }, number: -3 }
    expect(watchTargetSchema.safeParse(target).success).toBe(false)
  })

  it('rejects NaN and fractional numbers', () => {
    expect(watchTargetSchema.safeParse({ kind: 'github_issue', repository: { owner: 'a', repo: 'b' }, number: Number.NaN }).success).toBe(false)
    expect(watchTargetSchema.safeParse({ kind: 'github_issue', repository: { owner: 'a', repo: 'b' }, number: 1.5 }).success).toBe(false)
  })

  it('rejects empty owner', () => {
    const target = { kind: 'github_issue', repository: { owner: '', repo: 'b' }, number: 1 }
    expect(watchTargetSchema.safeParse(target).success).toBe(false)
  })

  it('rejects empty repo', () => {
    const target = { kind: 'github_issue', repository: { owner: 'a', repo: '' }, number: 1 }
    expect(watchTargetSchema.safeParse(target).success).toBe(false)
  })

  it('rejects an unknown kind', () => {
    const target = { kind: 'gitlab_issue', repository: { owner: 'a', repo: 'b' }, number: 1 }
    expect(watchTargetSchema.safeParse(target).success).toBe(false)
  })
})

describe('WatchCondition validation', () => {
  it('accepts every frozen state label', () => {
    for (const category of [
      'waiting_for_review',
      'waiting_for_ci',
      'waiting_for_merge',
      'waiting_for_maintainer',
      'competing_pr',
      'blocked_by_external_change',
      'waiting_for_issue_update',
    ]) {
      expect(watchConditionSchema.safeParse({ category }).success).toBe(true)
    }
  })

  it('rejects an unknown category', () => {
    expect(watchConditionSchema.safeParse({ category: 'maybe_later' }).success).toBe(false)
  })
})

describe('WatchTask validation', () => {
  it('accepts a fully valid task record', () => {
    const record = { ...taskInput(), id: 't1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', enabled: true, lastCheckedAt: null, lastSuccessfulSnapshot: null }
    expect(watchTaskSchema.safeParse(record).success).toBe(true)
  })

  it(`rejects interval below ${MIN_WATCH_INTERVAL_MINUTES}`, () => {
    const record = { ...taskInput(), id: 't1', intervalMinutes: MIN_WATCH_INTERVAL_MINUTES - 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', enabled: true, lastCheckedAt: null, lastSuccessfulSnapshot: null }
    expect(watchTaskSchema.safeParse(record).success).toBe(false)
  })

  it('rejects a non-integer interval', () => {
    const record = { ...taskInput(), id: 't1', intervalMinutes: 60.5, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', enabled: true, lastCheckedAt: null, lastSuccessfulSnapshot: null }
    expect(watchTaskSchema.safeParse(record).success).toBe(false)
  })

  it('rejects an unknown enum in persisted data (condition category)', () => {
    const record = { ...taskInput(), id: 't1', conditions: [{ category: 'unknown_state' }], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', enabled: true, lastCheckedAt: null, lastSuccessfulSnapshot: null }
    expect(watchTaskSchema.safeParse(record).success).toBe(false)
  })

  it('rejects missing required fields in persisted data', () => {
    const record = { ...taskInput(), id: 't1', createdAt: '2026-01-01T00:00:00.000Z' } as Record<string, unknown>
    delete record.updatedAt
    expect(watchTaskSchema.safeParse(record).success).toBe(false)
  })

  it('rejects unknown extra fields (strict schema)', () => {
    const record = { ...taskInput(), id: 't1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', enabled: true, lastCheckedAt: null, lastSuccessfulSnapshot: null, githubToken: 'secret' }
    expect(watchTaskSchema.safeParse(record).success).toBe(false)
  })
})

describe('WatchSuggestion validation', () => {
  it('accepts a fully valid suggestion record', () => {
    const record = { ...suggestionInput(), id: 's1', createdAt: '2026-01-01T00:00:00.000Z' }
    expect(watchSuggestionSchema.safeParse(record).success).toBe(true)
  })

  it('rejects a malformed createdAt', () => {
    const record = { ...suggestionInput(), id: 's1', createdAt: 'not-a-date' }
    expect(watchSuggestionSchema.safeParse(record).success).toBe(false)
  })
})

describe('WatchSnapshot validation', () => {
  it('accepts valid PR and Issue snapshots', () => {
    expect(watchSnapshotSchema.safeParse(prSnapshot()).success).toBe(true)
    expect(watchSnapshotSchema.safeParse(issueSnapshot()).success).toBe(true)
  })

  it('rejects an unknown snapshot kind / invalid enum', () => {
    expect(watchSnapshotSchema.safeParse({ kind: 'merge_request' }).success).toBe(false)
    expect(watchSnapshotSchema.safeParse({ ...prSnapshot(), state: 'merged' }).success).toBe(false)
  })
})

describe('Array normalization contract', () => {
  it('dedupes and sorts labels deterministically', () => {
    expect(sortedUnique(['bug', 'agent', 'bug', 'zebra', 'alpha'])).toEqual(['agent', 'alpha', 'bug', 'zebra'])
    expect(sortedUnique(['agent', 'bug'])).toEqual(sortedUnique(['bug', 'agent']))
  })

  it('dedupes linked PRs by owner/repo/number and sorts by key (deterministic)', () => {
    const a = { repository: { owner: 'o', repo: 'r' }, number: 10, state: 'open' as const }
    const b = { repository: { owner: 'o', repo: 'r' }, number: 2, state: 'closed' as const }
    const dup = { repository: { owner: 'o', repo: 'r' }, number: 10, state: 'open' as const }
    // Sort key is the string "owner/repo#number" — "…#10" < "…#2" lexicographically.
    expect(sortedUniqueLinkedPullRequests([b, a, dup, a])).toEqual([a, b])
    expect(sortedUniqueLinkedPullRequests([a, b])).toEqual(sortedUniqueLinkedPullRequests([b, a]))
  })
})
