import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { openStageWatchStore } from '../src/storage'
import { buildSuggestTool } from '../src/tools/stagewatch-suggest'
import { createTestStorage, type TestStorageHandle } from './helpers/storage'
import { fixedClockAt, makeSession, sequentialIdGen } from './fixtures'

const openHandles: TestStorageHandle[] = []

afterEach(async () => {
  while (openHandles.length > 0) {
    const handle = openHandles.pop()
    if (handle) await handle.close()
  }
})

/**
 * CORE SECURITY REGRESSION (P2.3):
 * `suggesting_monitoring_does_not_start_monitoring`
 *
 * invoke stagewatch_suggest → persist suggestion → (render UI) → do NOT click
 * → reopen persistence → WatchTask count == 0.
 */
describe('suggesting_monitoring_does_not_start_monitoring', () => {
  it('a persisted suggestion never creates a WatchTask, even after reopen', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stagewatch-consent-'))
    try {
      const handle = await createTestStorage(root)
      openHandles.push(handle)
      const session = makeSession()
      session.append('turn/start', { turn: 1 })
      const agent = { id: session.id, session } as unknown as Agent
      const store = await openStageWatchStore(handle.facility, {
        clock: fixedClockAt('2026-01-02T03:04:05.000Z').clock,
        idGen: sequentialIdGen('id').idGen,
      })
      const tool = buildSuggestTool(store)

      // 1. Agent proposes monitoring (tool call only).
      const result = await tool.execute(
        {
          target: { kind: 'github_pull_request', owner: 'BerriAI', repo: 'litellm', number: 37677 },
          reason: 'competing_pr',
          explanation: '存在同范围竞争 PR',
        },
        { agent, signal: new AbortController().signal } as never,
      )
      expect(result).toMatchObject({ status: 'suggested', created: true })
      expect(store.suggestions.list()).toHaveLength(1)
      // 2. No click → no task.
      expect(store.tasks.list()).toHaveLength(0)
      expect(store.tasks.listEnabled()).toHaveLength(0)

      // 3. Reopen the persistence (new domain/facility instance) — still no task.
      await store.close()
      await handle.close()
      openHandles.pop()
      const reopened = await createTestStorage(root)
      openHandles.push(reopened)
      const store2 = await openStageWatchStore(reopened.facility, {})
      expect(store2.suggestions.list()).toHaveLength(1)
      expect(store2.tasks.list()).toHaveLength(0)
      expect(store2.tasks.listEnabled()).toHaveLength(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

