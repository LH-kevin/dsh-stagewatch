import { z } from 'zod'

/**
 * Minimal zod DTO schemas for the GitHub REST payloads StageWatch actually
 * reads (frozen P2.4). Only the fields needed for normalization are declared;
 * extra payload fields are ignored (raw payload is never persisted).
 */

const userDtoSchema = z.object({
  login: z.string(),
  type: z.string().optional(),
})

export const pullRequestDtoSchema = z.object({
  state: z.string(),
  merged: z.boolean(),
  draft: z.boolean().optional(),
  updated_at: z.string(),
  head: z.object({ sha: z.string() }),
  user: userDtoSchema.optional(),
  requested_reviewers: z.array(userDtoSchema).optional(),
  requested_teams: z.array(z.object({})).optional(),
})
export type PullRequestDto = z.infer<typeof pullRequestDtoSchema>

export const issueDtoSchema = z.object({
  state: z.string(),
  updated_at: z.string(),
  labels: z.array(z.object({ name: z.string() })).optional(),
  assignees: z.array(userDtoSchema).optional(),
  user: userDtoSchema.optional(),
  pull_request: z.unknown().optional(),
})
export type IssueDto = z.infer<typeof issueDtoSchema>

export const reviewDtoSchema = z.object({
  id: z.number(),
  user: userDtoSchema.optional(),
  state: z.string(),
  submitted_at: z.string().nullable(),
})
export type ReviewDto = z.infer<typeof reviewDtoSchema>

export const checkRunDtoSchema = z.object({
  status: z.string(),
  conclusion: z.string().nullable(),
})
export type CheckRunDto = z.infer<typeof checkRunDtoSchema>

export const checkRunsPageDtoSchema = z.object({
  total_count: z.number().optional(),
  check_runs: z.array(checkRunDtoSchema),
})
export type CheckRunsPageDto = z.infer<typeof checkRunsPageDtoSchema>

export const combinedStatusDtoSchema = z.object({
  state: z.string(),
  total_count: z.number().optional(),
})
export type CombinedStatusDto = z.infer<typeof combinedStatusDtoSchema>

export const commentDtoSchema = z.object({
  id: z.number(),
  user: userDtoSchema.optional(),
  author_association: z.string(),
  created_at: z.string(),
  updated_at: z.string().optional(),
  body: z.string().optional(),
  html_url: z.string().optional(),
})
export type CommentDto = z.infer<typeof commentDtoSchema>

export const timelineEventDtoSchema = z.object({
  event: z.string(),
  source: z
    .object({
      issue: z
        .object({
          number: z.number(),
          repository_url: z.string().optional(),
          pull_request: z
            .object({
              merged_at: z.string().nullable().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
})
export type TimelineEventDto = z.infer<typeof timelineEventDtoSchema>
