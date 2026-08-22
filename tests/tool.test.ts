import { afterEach, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { openStageWatchStore } from '../src/storage'
import { buildSuggestTool, originOfAgent, SUGGEST_TOOL_NAME } from '../src/tools/stagewatch-suggest'
import { StageWatchValidationError } from '../src/errors'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import { fixedClockAt, makeSession, sequentialIdGen } from './fixtures'
import { prTarget, issueTarget } from './fixtures'

const openHandles: TestStorageHandle[] = []

afterEach(async () => {
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
})

/** Real storage stack + a detached real Session with an open turn. */
async function makeHarness(turn = 1) {
  const handle = await createTestStorage()
  openHandles.push(handle)
  const session = makeSession()
  session.append('turn/start', { turn })
  const store = await openStageWatchStore(handle.facility, {
    clock: fixedClockAt('2026-01-02T03:04:05.000Z').clock,
    idGen: sequentialIdGen('id').idGen,
  })
  const agent = { id: session.id, session } as unknown as Agent
  const tool = buildSuggestTool(store)
  return { handle, store, session, agent, tool }
}

const exec = (agent: Agent, signal = new AbortController().signal) =>
  ({ agent, signal, name: SUGGEST_TOOL_NAME } as never)

const validArgs = {
  target: { kind: 'github_pull_request', owner: 'BerriAI', repo: 'litellm', number: 37677 },
  reason: 'competing_pr',
  explanation: '存在同范围竞争 PR，等待关闭或合并',
}

describe('stagewatch_suggest tool', () => {
  it('persists a valid PR suggestion', async () => {
    const { store, agent, tool } = await makeHarness(10)
    const result = await tool.execute(validArgs, exec(agent))
    expect(result).toMatchObject({ status: 'suggested', created: true })
    const suggestions = store.suggestions.list()
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]?.target).toEqual(prTarget)
    expect(suggestions[0]?.reason).toBe(validArgs.explanation)
    expect(suggestions[0]?.suggestedConditions).toEqual([{ category: 'competing_pr' }])
    expect(suggestions[0]?.suggestedIntervalMinutes).toBe(60)
  })

  it('persists a valid Issue suggestion', async () => {
    const { store, agent, tool } = await makeHarness(10)
    await tool.execute(
      { ...validArgs, target: { kind: 'github_issue', owner: 'BerriAI', repo: 'litellm', number: 37269 }, reason: 'waiting_for_issue_update' },
      exec(agent),
    )
    const suggestions = store.suggestions.list()
    expect(suggestions[0]?.target).toEqual(issueTarget)
    expect(suggestions[0]?.suggestedConditions).toEqual([{ category: 'waiting_for_issue_update' }])
  })

  it('rejects an invalid target (number 0)', async () => {
    const { agent, tool } = await makeHarness(10)
    await expect(
      tool.execute({ ...validArgs, target: { kind: 'github_pull_request', owner: 'a', repo: 'b', number: 0 } }, exec(agent)),
    ).rejects.toThrow(StageWatchValidationError)
  })

  it('rejects an invalid interval (below 15)', async () => {
    const { agent, tool } = await makeHarness(10)
    await expect(
      tool.execute({ ...validArgs, suggestedIntervalMinutes: 5 }, exec(agent)),
    ).rejects.toThrow(StageWatchValidationError)
  })

  it('creates zero WatchTasks', async () => {
    const { store, agent, tool } = await makeHarness(10)
    await tool.execute(validArgs, exec(agent))
    expect(store.tasks.list()).toHaveLength(0)
    expect(store.tasks.listEnabled()).toHaveLength(0)
  })

  it('derives the origin session from the runtime session', async () => {
    const { session, agent, tool, store } = await makeHarness(10)
    await tool.execute(validArgs, exec(agent))
    expect(store.suggestions.list()[0]?.originatingSessionId).toBe(String(session.id))
  })

  it('derives the origin turn from the runtime session log', async () => {
    const { agent, tool, store } = await makeHarness(10)
    await tool.execute(validArgs, exec(agent))
    expect(store.suggestions.list()[0]?.originatingTurnId).toBe('10')
  })

  it('rejects origin ids supplied by the model (they are not part of the tool input)', async () => {
    const { agent, tool } = await makeHarness(10)
    // The tool args schema has NO session/turn fields — extra keys are rejected.
    await expect(
      tool.execute({ ...validArgs, originatingSessionId: 'forged', originatingTurnId: '99' }, exec(agent)),
    ).rejects.toThrow(StageWatchValidationError)
    await expect(
      tool.execute(validArgs as never, exec(agent)),
    ).resolves.toBeDefined()
  })

  it('returns the existing suggestion on a repeated equivalent call (no duplicate action)', async () => {
    const { store, agent, tool } = await makeHarness(10)
    const first = await tool.execute(validArgs, exec(agent))
    const second = await tool.execute(validArgs, exec(agent))
    expect(second).toMatchObject({ created: false })
    expect((second as { suggestionId: string }).suggestionId).toBe((first as { suggestionId: string }).suggestionId)
    expect(store.suggestions.list()).toHaveLength(1)
  })

  it('originOfAgent throws outside an open turn', async () => {
    const session = makeSession()
    const agent = { id: session.id, session } as unknown as Agent
    expect(() => originOfAgent(agent)).toThrow(StageWatchValidationError)
  })
})

