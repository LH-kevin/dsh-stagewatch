import { describe, expect, it } from 'vitest'
import { diff, changeFingerprint, prLifecycle, reviewDecision } from '../src/watcher/diff'
import type { WatchSnapshot } from '../src/model/snapshot'
import { prSnapshot, issueSnapshot } from './fixtures'

function pr(overrides: Partial<Extract<WatchSnapshot, { kind: 'pull_request' }>> = {}): WatchSnapshot {
  return prSnapshot({
    state: 'open',
    merged: false,
    draft: true,
    reviewState: null,
    checkState: 'pending',
    latestRelevantComment: null,
    ...overrides,
  })
}

function issue(overrides: Partial<Extract<WatchSnapshot, { kind: 'issue' }>> = {}): WatchSnapshot {
  return issueSnapshot({ ...overrides })
}

describe('PR semantic diff matrix', () => {
  it('identical PR produces no event', () => {
    const snapshot = pr()
    expect(diff(snapshot, snapshot)).toEqual([])
  })

  it('open → closed unmerged', () => {
    const changes = diff(pr(), pr({ state: 'closed', merged: false }))
    expect(changes.map((c) => c.type)).toEqual(['state-change'])
    expect(changes[0]?.fingerprintInput).toEqual({ from: 'open', to: 'closed' })
  })

  it('open → merged', () => {
    const changes = diff(pr(), pr({ state: 'closed', merged: true }))
    expect(changes.map((c) => c.type)).toEqual(['state-change'])
    expect(changes[0]?.fingerprintInput).toEqual({ from: 'open', to: 'merged' })
  })

  it('closed unmerged → reopened', () => {
    const changes = diff(pr({ state: 'closed', merged: false }), pr({ state: 'open' }))
    expect(changes.map((c) => c.type)).toEqual(['state-change'])
    expect(changes[0]?.fingerprintInput).toEqual({ from: 'closed', to: 'open' })
  })

  it('draft → ready', () => {
    const changes = diff(pr({ draft: true }), pr({ draft: false }))
    expect(changes.map((c) => c.type)).toEqual(['draft-change'])
  })

  it('ready → draft', () => {
    const changes = diff(pr({ draft: false }), pr({ draft: true }))
    expect(changes.map((c) => c.type)).toEqual(['draft-change'])
  })

  it('review none → approved', () => {
    const changes = diff(pr({ reviewState: null }), pr({ reviewState: 'APPROVED' }))
    expect(changes.map((c) => c.type)).toEqual(['review-change'])
  })

  it('review required → changes requested', () => {
    const changes = diff(
      pr({ reviewState: 'REVIEW_REQUIRED' }),
      pr({ reviewState: 'CHANGES_REQUESTED' }),
    )
    expect(changes.map((c) => c.type)).toEqual(['review-change'])
  })

  it('changes requested → approved', () => {
    const changes = diff(
      pr({ reviewState: 'CHANGES_REQUESTED' }),
      pr({ reviewState: 'APPROVED' }),
    )
    expect(changes.map((c) => c.type)).toEqual(['review-change'])
  })

  it('approved → changes requested', () => {
    const changes = diff(pr({ reviewState: 'APPROVED' }), pr({ reviewState: 'CHANGES_REQUESTED' }))
    expect(changes.map((c) => c.type)).toEqual(['review-change'])
  })

  it('null ↔ REVIEW_REQUIRED is NOT a review event (no decision change)', () => {
    expect(diff(pr({ reviewState: null }), pr({ reviewState: 'REVIEW_REQUIRED' }))).toEqual([])
    expect(diff(pr({ reviewState: 'REVIEW_REQUIRED' }), pr({ reviewState: null }))).toEqual([])
  })

  it('CI pending → success', () => {
    const changes = diff(pr({ checkState: 'pending' }), pr({ checkState: 'success' }))
    expect(changes.map((c) => c.type)).toEqual(['ci-change'])
  })

  it('CI pending → failure', () => {
    const changes = diff(pr({ checkState: 'pending' }), pr({ checkState: 'failure' }))
    expect(changes.map((c) => c.type)).toEqual(['ci-change'])
  })

  it('CI failure → success', () => {
    const changes = diff(pr({ checkState: 'failure' }), pr({ checkState: 'success' }))
    expect(changes.map((c) => c.type)).toEqual(['ci-change'])
  })

  it('CI success → failure', () => {
    const changes = diff(pr({ checkState: 'success' }), pr({ checkState: 'failure' }))
    expect(changes.map((c) => c.type)).toEqual(['ci-change'])
  })

  it('CI failure → pending (rerun)', () => {
    const changes = diff(pr({ checkState: 'failure' }), pr({ checkState: 'pending' }))
    expect(changes.map((c) => c.type)).toEqual(['ci-change'])
  })

  it('CI none → success is NOT an event (no transition matrix entry)', () => {
    expect(diff(pr({ checkState: null }), pr({ checkState: 'success' }))).toEqual([])
  })

  it('new relevant comment produces one comment event keyed by id', () => {
    const comment = { id: '123', author: 'maint', authorRole: 'maintainer' as const, body: 'lgtm', createdAt: '2026-01-01T00:00:00.000Z' }
    const changes = diff(pr(), pr({ latestRelevantComment: comment }))
    expect(changes.map((c) => c.type)).toEqual(['comment'])
    expect(changes[0]?.fingerprintInput).toEqual({ commentId: '123' })
  })

  it('same relevant comment → no event (even if excerpt changed)', () => {
    const old = pr({ latestRelevantComment: { id: '9', author: 'maint', authorRole: 'maintainer', body: 'old excerpt', createdAt: '2026-01-01T00:00:00.000Z' } })
    const next = pr({ latestRelevantComment: { id: '9', author: 'maint', authorRole: 'maintainer', body: 'new excerpt', createdAt: '2026-01-01T00:00:00.000Z' } })
    expect(diff(old, next)).toEqual([])
  })

  it('updatedAt-only change produces no event', () => {
    const a = pr({ updatedAt: '2026-01-01T00:00:00.000Z' })
    const b = pr({ updatedAt: '2026-01-02T00:00:00.000Z' })
    expect(diff(a, b)).toEqual([])
  })

  it('multi-event PR follows the frozen priority (lifecycle, draft, review, CI, comment)', () => {
    const previous = pr({ state: 'open', merged: false, draft: true, reviewState: null, checkState: 'pending', latestRelevantComment: null })
    const current = pr({
      state: 'closed',
      merged: true,
      draft: false,
      reviewState: 'APPROVED',
      checkState: 'success',
      latestRelevantComment: { id: '1', author: 'maint', authorRole: 'maintainer', body: 'ok', createdAt: '2026-01-01T00:00:00.000Z' },
    })
    const changes = diff(previous, current)
    expect(changes.map((c) => c.type)).toEqual([
      'state-change',
      'draft-change',
      'review-change',
      'ci-change',
      'comment',
    ])
  })
})

describe('Issue semantic diff matrix', () => {
  it('identical Issue produces no event', () => {
    const snapshot = issue()
    expect(diff(snapshot, snapshot)).toEqual([])
  })

  it('open → closed', () => {
    const changes = diff(issue({ state: 'open' }), issue({ state: 'closed' }))
    expect(changes.map((c) => c.type)).toEqual(['state-change'])
  })

  it('closed → reopened', () => {
    const changes = diff(issue({ state: 'closed' }), issue({ state: 'open' }))
    expect(changes.map((c) => c.type)).toEqual(['state-change'])
  })

  it('label added', () => {
    const changes = diff(issue({ labels: ['bug'] }), issue({ labels: ['bug', 'agent'] }))
    expect(changes.map((c) => c.type)).toEqual(['labels-change'])
    expect(changes[0]?.fingerprintInput).toEqual({ added: ['agent'], removed: [] })
  })

  it('label removed', () => {
    const changes = diff(issue({ labels: ['bug', 'agent'] }), issue({ labels: ['bug'] }))
    expect(changes.map((c) => c.type)).toEqual(['labels-change'])
    expect(changes[0]?.fingerprintInput).toEqual({ added: [], removed: ['agent'] })
  })

  it('label reorder only → no event', () => {
    expect(diff(issue({ labels: ['bug', 'agent'] }), issue({ labels: ['agent', 'bug'] }))).toEqual([])
  })

  it('assignee added', () => {
    const changes = diff(issue({ assignees: ['alice'] }), issue({ assignees: ['alice', 'bob'] }))
    expect(changes.map((c) => c.type)).toEqual(['assignees-change'])
  })

  it('assignee removed', () => {
    const changes = diff(issue({ assignees: ['alice', 'bob'] }), issue({ assignees: ['alice'] }))
    expect(changes.map((c) => c.type)).toEqual(['assignees-change'])
  })

  it('assignee reorder only → no event', () => {
    expect(diff(issue({ assignees: ['bob', 'alice'] }), issue({ assignees: ['alice', 'bob'] }))).toEqual([])
  })

  it('new relevant comment', () => {
    const comment = { id: '7', author: 'maint', authorRole: 'maintainer' as const, body: 'hi', createdAt: '2026-01-01T00:00:00.000Z' }
    const changes = diff(issue(), issue({ latestRelevantComment: comment }))
    expect(changes.map((c) => c.type)).toEqual(['comment'])
  })

  it('same relevant comment → no event', () => {
    const comment = { id: '7', author: 'maint', authorRole: 'maintainer' as const, body: 'hi', createdAt: '2026-01-01T00:00:00.000Z' }
    expect(diff(issue({ latestRelevantComment: comment }), issue({ latestRelevantComment: comment }))).toEqual([])
  })

  it('linked PR added (one event per PR, canonical order)', () => {
    const a = { repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37677, state: 'open' as const }
    const b = { repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37000, state: 'open' as const }
    const changes = diff(issue(), issue({ linkedPullRequests: [b, a] }))
    expect(changes.map((c) => c.type)).toEqual(['linked-pr-change', 'linked-pr-change'])
    expect(changes.map((c) => c.fingerprintInput)).toEqual([
      { repo: 'BerriAI/litellm', number: 37000, action: 'added' },
      { repo: 'BerriAI/litellm', number: 37677, action: 'added' },
    ])
  })

  it('linked PR open → merged', () => {
    const from = { repository: { owner: 'o', repo: 'r' }, number: 1, state: 'open' as const }
    const to = { repository: { owner: 'o', repo: 'r' }, number: 1, state: 'merged' as const }
    const changes = diff(issue({ linkedPullRequests: [from] }), issue({ linkedPullRequests: [to] }))
    expect(changes.map((c) => c.type)).toEqual(['linked-pr-change'])
    expect(changes[0]?.fingerprintInput).toEqual({ repo: 'o/r', number: 1, from: 'open', to: 'merged' })
  })

  it('linked PR open → closed', () => {
    const from = { repository: { owner: 'o', repo: 'r' }, number: 1, state: 'open' as const }
    const to = { repository: { owner: 'o', repo: 'r' }, number: 1, state: 'closed' as const }
    const changes = diff(issue({ linkedPullRequests: [from] }), issue({ linkedPullRequests: [to] }))
    expect(changes.map((c) => c.type)).toEqual(['linked-pr-change'])
  })

  it('linked PR closed → reopened', () => {
    const from = { repository: { owner: 'o', repo: 'r' }, number: 1, state: 'closed' as const }
    const to = { repository: { owner: 'o', repo: 'r' }, number: 1, state: 'open' as const }
    const changes = diff(issue({ linkedPullRequests: [from] }), issue({ linkedPullRequests: [to] }))
    expect(changes.map((c) => c.type)).toEqual(['linked-pr-change'])
  })

  it('linked PR ordering only → no event', () => {
    const a = { repository: { owner: 'o', repo: 'r' }, number: 1, state: 'open' as const }
    const b = { repository: { owner: 'o', repo: 'r' }, number: 2, state: 'open' as const }
    expect(diff(issue({ linkedPullRequests: [a, b] }), issue({ linkedPullRequests: [b, a] }))).toEqual([])
  })

  it('updatedAt-only change produces no event', () => {
    const a = issue({ updatedAt: '2026-01-01T00:00:00.000Z' })
    const b = issue({ updatedAt: '2026-01-02T00:00:00.000Z' })
    expect(diff(a, b)).toEqual([])
  })
})

describe('diff determinism', () => {
  it('repeated invocation yields identical output (order + fingerprints)', () => {
    const previous = pr({ state: 'open', draft: true, reviewState: null, checkState: 'pending' })
    const current = pr({
      state: 'closed',
      merged: true,
      draft: false,
      reviewState: 'APPROVED',
      checkState: 'success',
      latestRelevantComment: { id: '1', author: 'maint', authorRole: 'maintainer', body: 'ok', createdAt: '2026-01-01T00:00:00.000Z' },
    })
    const first = diff(previous, current)
    for (let i = 0; i < 100; i++) {
      const again = diff(previous, current)
      expect(again.map((c) => c.type)).toEqual(first.map((c) => c.type))
      expect(again.map(changeFingerprint)).toEqual(first.map(changeFingerprint))
    }
  })

  it('helpers are canonical', () => {
    expect(prLifecycle(pr({ state: 'closed', merged: true }) as Extract<WatchSnapshot, { kind: 'pull_request' }>)).toBe('merged')
    expect(reviewDecision(null)).toBe('none')
    expect(reviewDecision('REVIEW_REQUIRED')).toBe('none')
    expect(reviewDecision('APPROVED')).toBe('approved')
  })
})
