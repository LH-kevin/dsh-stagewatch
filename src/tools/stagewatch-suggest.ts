import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { sessionId, turnId, type SessionId, type TurnId } from '../model/ids.js'
import { MIN_WATCH_INTERVAL_MINUTES, DEFAULT_WATCH_INTERVAL_MINUTES } from '../model/validation-shared.js'
import { WATCH_STATE_LABELS, watchConditionSchema, type WatchStateLabel } from '../model/condition.js'
import { canonicalTargetKey, type WatchTarget } from '../model/target.js'
import { StageWatchValidationError } from '../errors.js'
import type { StageWatchStore } from '../storage/stagewatch-store.js'

/**
 * stagewatch_suggest — the ONLY way an agent proposes monitoring.
 *
 * Contract (P2.3):
 *   - persists a WatchSuggestion only; NEVER creates a WatchTask
 *     (Constraint C: explicit user consent happens later via the UI button).
 *   - origin (session/turn) is derived from the runtime execution context
 *     (`exec.agent` + the durable session log), never from model arguments.
 *   - repeated equivalent calls in the same turn return the existing
 *     suggestion instead of duplicating it.
 */

export const SUGGEST_TOOL_NAME = 'stagewatch_suggest'

/** Tool-wire arguments (flat target per the P2.3 input contract). */
const toolArgsSchema = z.strictObject({
  target: z.strictObject({
    kind: z.enum(['github_pull_request', 'github_issue']),
    owner: z.string().min(1),
    repo: z.string().min(1),
    number: z.number().int().min(1),
  }),
  reason: z.enum(WATCH_STATE_LABELS),
  explanation: z.string().min(1),
  suggestedConditions: z.array(watchConditionSchema).optional(),
  suggestedIntervalMinutes: z.number().int().min(MIN_WATCH_INTERVAL_MINUTES).optional(),
})

interface NormalizedProposal {
  target: WatchTarget
  reason: WatchStateLabel
  explanation: string
  conditions: { category: WatchStateLabel }[]
  intervalMinutes: number
}

const SUGGEST_DESCRIPTION = [
  'Propose monitoring a GitHub pull request or issue when the current task has entered a',
  'WAITING / OBSERVING / BLOCKED_BY_EXTERNAL_STATE state and cannot continue until an external',
  'GitHub state changes. Use it for: waiting for review, waiting for CI, waiting for merge,',
  'waiting for a maintainer, a competing PR, an external blocker, or waiting for an issue update.',
  'This only RECORDS a monitoring suggestion so the user can start a watch with one click.',
  'It does NOT start any monitoring. Do NOT use it for: ordinary completed tasks, summaries,',
  '"maybe check later", merely mentioning GitHub, or when development can continue now.',
].join(' ')

/** Canonical tool output in the dsh-tools value-schema DSL. */
const SUGGEST_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', const: 'suggested', required: true },
    suggestionId: { type: 'string', required: true },
    created: { type: 'boolean', required: true },
    target: {
      type: 'object',
      additionalProperties: false,
      required: true,
      properties: {
        kind: { type: 'string', required: true },
        owner: { type: 'string', required: true },
        repo: { type: 'string', required: true },
        number: { type: 'integer', required: true },
      },
    },
    note: { type: 'string', required: true },
  },
} as const

interface SuggestOutput {
  status: 'suggested'
  suggestionId: string
  created: boolean
  target: { kind: 'github_pull_request' | 'github_issue'; owner: string; repo: string; number: number }
  note: string
}

function renderSuggestResult(_args: unknown, value: JsonValue): ContentBlock[] {
  const out = value as unknown as SuggestOutput
  const targetLabel = `${out.target.repo} ${out.target.kind === 'github_pull_request' ? 'PR' : 'Issue'} #${out.target.number}`
  const text =
    out.created === false
      ? `Monitoring suggestion for ${targetLabel} already recorded (id ${out.suggestionId}). The user has not started monitoring.`
      : `Monitoring suggestion recorded for ${targetLabel} (id ${out.suggestionId}). The user has NOT started monitoring — no watch is active until the user clicks the button.`
  return [{ type: 'text', text }]
}

/** Derive the authoritative origin from the runtime agent + durable session log. */
export function originOfAgent(agent: Agent): { sessionId: SessionId; turnId: TurnId } {
  const session = agent.session
  let open: number | undefined
  for (const event of session.events) {
    if (event.type === 'turn/start') open = event.data.turn
    else if (event.type === 'turn/end' && event.data.turn === open) open = undefined
  }
  if (open === undefined) {
    throw new StageWatchValidationError('stagewatch_suggest must run inside an open agent turn')
  }
  return { sessionId: sessionId(String(session.id)), turnId: turnId(String(open)) }
}

function parseToolArgs(args: unknown): NormalizedProposal {
  const result = toolArgsSchema.safeParse(args)
  if (!result.success) {
    throw new StageWatchValidationError(`invalid stagewatch_suggest arguments: ${result.error.message}`)
  }
  const target: WatchTarget =
    result.data.target.kind === 'github_pull_request'
      ? {
          kind: 'github_pull_request',
          repository: { owner: result.data.target.owner, repo: result.data.target.repo },
          number: result.data.target.number,
        }
      : {
          kind: 'github_issue',
          repository: { owner: result.data.target.owner, repo: result.data.target.repo },
          number: result.data.target.number,
        }
  const conditions =
    result.data.suggestedConditions === undefined || result.data.suggestedConditions.length === 0
      ? [{ category: result.data.reason }]
      : [
          { category: result.data.reason },
          ...result.data.suggestedConditions.filter((c) => c.category !== result.data.reason),
        ]
  return {
    target,
    reason: result.data.reason,
    explanation: result.data.explanation,
    conditions,
    intervalMinutes: result.data.suggestedIntervalMinutes ?? DEFAULT_WATCH_INTERVAL_MINUTES,
  }
}

export function buildSuggestTool(store: StageWatchStore): ToolDefinition {
  return defineTool({
    name: SUGGEST_TOOL_NAME,
    description: SUGGEST_DESCRIPTION,
    parameters: {
      target: {
        type: 'object',
        additionalProperties: false,
        required: true,
        description: 'The GitHub PR or Issue to propose monitoring.',
        properties: {
          kind: { type: 'string', enum: ['github_pull_request', 'github_issue'], required: true },
          owner: { type: 'string', required: true, description: 'GitHub repository owner.' },
          repo: { type: 'string', required: true, description: 'GitHub repository name.' },
          number: { type: 'integer', required: true, description: 'PR or Issue number (positive integer).' },
        },
      },
      reason: {
        type: 'string',
        required: true,
        enum: [...WATCH_STATE_LABELS],
        description: 'Why monitoring is warranted (the WAITING/OBSERVING category).',
      },
      explanation: {
        type: 'string',
        required: true,
        description: 'Human-readable explanation the user will see on the suggestion button.',
      },
      suggestedConditions: {
        type: 'array',
        description: `Optional extra condition categories; defaults to the single 'reason' category.`,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: { category: { type: 'string', enum: [...WATCH_STATE_LABELS] } },
        },
      },
      suggestedIntervalMinutes: {
        type: 'integer',
        description: `Optional suggested poll interval in minutes (>= ${MIN_WATCH_INTERVAL_MINUTES}); defaults to ${DEFAULT_WATCH_INTERVAL_MINUTES}.`,
      },
    },
    output: {
      schema: SUGGEST_OUTPUT_SCHEMA,
      render: renderSuggestResult,
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) {
        throw new StageWatchValidationError('stagewatch_suggest requires an agent execution context')
      }
      const proposal = parseToolArgs(args)
      const origin = originOfAgent(agent)
      const targetKey = canonicalTargetKey(proposal.target)

      // Duplicate policy: same session + turn + target + primary category → return existing.
      const existing = store.suggestions
        .list()
        .find(
          (s) =>
            s.originatingSessionId === origin.sessionId &&
            s.originatingTurnId === origin.turnId &&
            canonicalTargetKey(s.target) === targetKey &&
            s.suggestedConditions.some((c) => c.category === proposal.reason),
        )
      if (existing !== undefined) {
        const result: SuggestOutput = {
          status: 'suggested',
          suggestionId: existing.id,
          created: false,
          target: {
            kind: existing.target.kind,
            owner: existing.target.repository.owner,
            repo: existing.target.repository.repo,
            number: existing.target.number,
          },
          note: 'Monitoring suggestion recorded. The user has not started monitoring. Do not claim that monitoring is active.',
        }
        return result
      }

      const suggestion = await store.suggestions.create({
        provider: 'github',
        target: proposal.target,
        reason: proposal.explanation,
        suggestedConditions: proposal.conditions,
        suggestedIntervalMinutes: proposal.intervalMinutes,
        originatingSessionId: origin.sessionId,
        originatingTurnId: origin.turnId,
      })
      const result: SuggestOutput = {
        status: 'suggested',
        suggestionId: suggestion.id,
        created: true,
        target: {
          kind: suggestion.target.kind,
          owner: suggestion.target.repository.owner,
          repo: suggestion.target.repository.repo,
          number: suggestion.target.number,
        },
        note: 'Monitoring suggestion recorded. The user has not started monitoring. Do not claim that monitoring is active.',
      }
      return result
    },
  })
}

/** Install the tool on every later-created agent (dsh-schedule registration pattern). */
export function installStagewatchSuggestTool(ctx: Context, store: StageWatchStore): () => void {
  return ctx.on('agent/created', ({ agent }) => {
    agent.ctx.effect(() => {
      return agent.ctx.tools.register(buildSuggestTool(store))
    })
  })
}
