import { afterEach, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { openStageWatchStore } from '../src/storage'
import { StageWatchService } from '../src/service/stagewatch-service'
import { buildSuggestTool } from '../src/tools/stagewatch-suggest'
import { sessionId, turnId } from '../src/model'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import { makeSession, suggestionInput } from './fixtures'

const openHandles: TestStorageHandle[] = []

afterEach(async () => {
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
})

async function makeStore() {
  const handle = await createTestStorage()
  openHandles.push(handle)
  const store = await openStageWatchStore(handle.facility, {})
  const service = new StageWatchService(handle.ctx, store)
  return { handle, store, service }
}

const SESSION_A = sessionId('session-a')
const SESSION_B = sessionId('session-b')
const TURN_10 = turnId('10')

/**
 * Turn binding (P2.3): a suggestion bound to (session A, turn 10) must be
 * queryable exactly for that turn, never for adjacent turns or other sessions.
 * The join key is the durable origin pair, never a latest-message heuristic.
 */
describe('turn binding', () => {
  it('suggestion for session A / turn 10 appears on turn 10', async () => {
    const { store, service } = await makeStore()
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: SESSION_A, originatingTurnId: TURN_10 }),
    )
    const turn10 = await service.listWatchSuggestions({ sessionId: 'session-a', turn: '10' })
    expect(turn10.ok && turn10.value).toHaveLength(1)
  })

  it('does not appear on turn 9', async () => {
    const { store, service } = await makeStore()
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: SESSION_A, originatingTurnId: TURN_10 }),
    )
    const turn9 = await service.listWatchSuggestions({ sessionId: 'session-a', turn: '9' })
    expect(turn9.ok && turn9.value).toHaveLength(0)
  })

  it('does not appear on turn 11', async () => {
    const { store, service } = await makeStore()
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: SESSION_A, originatingTurnId: TURN_10 }),
    )
    const turn11 = await service.listWatchSuggestions({ sessionId: 'session-a', turn: '11' })
    expect(turn11.ok && turn11.value).toHaveLength(0)
  })

  it('does not appear in session B', async () => {
    const { store, service } = await makeStore()
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: SESSION_A, originatingTurnId: TURN_10 }),
    )
    const sessionB = await service.listWatchSuggestions({ sessionId: 'session-b', turn: '10' })
    expect(sessionB.ok && sessionB.value).toHaveLength(0)
  })

  it('two distinct suggestions on the same turn remain distinct', async () => {
    const { store, service } = await makeStore()
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: SESSION_A, originatingTurnId: TURN_10 }),
    )
    await store.suggestions.create(
      suggestionInput({
        originatingSessionId: SESSION_A,
        originatingTurnId: TURN_10,
        target: { kind: 'github_issue', repository: { owner: 'BerriAI', repo: 'litellm' }, number: 37269 },
        reason: 'waiting for issue update',
      }),
    )
    const turn10 = await service.listWatchSuggestions({ sessionId: 'session-a', turn: '10' })
    expect(turn10.ok && turn10.value).toHaveLength(2)
  })

  it('a duplicate logical suggestion is not created twice by the tool (single rendered action)', async () => {
    const handle = await createTestStorage()
    openHandles.push(handle)
    const session = makeSession()
    session.append('turn/start', { turn: 10 })
    const agent = { id: session.id, session } as unknown as Agent
    const store = await openStageWatchStore(handle.facility, {})
    const tool = buildSuggestTool(store)
    const exec = { agent, signal: new AbortController().signal } as never
    await tool.execute(
      { target: { kind: 'github_pull_request', owner: 'BerriAI', repo: 'litellm', number: 37677 }, reason: 'competing_pr', explanation: 'x' },
      exec,
    )
    await tool.execute(
      { target: { kind: 'github_pull_request', owner: 'BerriAI', repo: 'litellm', number: 37677 }, reason: 'competing_pr', explanation: 'x' },
      exec,
    )
    // One persisted suggestion → the turn query returns exactly one action row.
    const service = new StageWatchService(handle.ctx, store)
    const turn10 = await service.listWatchSuggestions({
      sessionId: String(session.id),
      turn: '10',
    })
    expect(turn10.ok && turn10.value).toHaveLength(1)
  })

  it('session B can hold its own suggestion for the same turn number', async () => {
    const { store, service } = await makeStore()
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: SESSION_A, originatingTurnId: TURN_10 }),
    )
    await store.suggestions.create(
      suggestionInput({ originatingSessionId: SESSION_B, originatingTurnId: TURN_10 }),
    )
    const forA = await service.listWatchSuggestions({ sessionId: 'session-a', turn: '10' })
    const forB = await service.listWatchSuggestions({ sessionId: 'session-b', turn: '10' })
    expect(forA.ok && forA.value).toHaveLength(1)
    expect(forB.ok && forB.value).toHaveLength(1)
  })
})

