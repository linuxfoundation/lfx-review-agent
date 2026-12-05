// Copyright The Linux Foundation and each contributor to LFX.
// SPDX-License-Identifier: MIT
import { z } from "zod";
const user = z.object({ login: z.string() });
const ref = z.object({ sha: z.string(), ref: z.string().optional() });
export const prMetadata = z.object({
  number: z.number(), state: z.string(), merged: z.boolean().optional(),
  draft: z.boolean().optional(), head: ref,
  base: ref.extend({ repo: z.object({ private: z.boolean() }).optional() }), user,
  title: z.string().optional(), body: z.string().nullable().optional(),
  html_url: z.string().optional(), author_association: z.string().optional(),
  created_at: z.string().optional(),
  mergeable: z.boolean().nullable().optional(), mergeable_state: z.string().optional(),
  additions: z.number().optional(), deletions: z.number().optional(),
  changed_files: z.number().optional(), review_comments: z.number().optional(),
});
export const reviewMetadata = z.object({
  id: z.number(), state: z.string(), body: z.string().nullable(), user: user.nullable(),
  commit_id: z.string().nullable().optional(), submitted_at: z.string().nullable().optional(),
  html_url: z.string().optional(),
});
export const commentMetadata = z.object({
  id: z.number(), body: z.string().optional(), user: user.nullable(),
  updated_at: z.string(), created_at: z.string().optional(),
  html_url: z.string().optional(), author_association: z.string().optional(),
});
// Issue events, narrowed to the two fields the controller reads: a pull
// request's events can run to hundreds of KB, and the controller's state is
// saved between tool calls.
export const eventMetadata = z.object({
  event: z.string(), created_at: z.string().optional(),
});
// Review material pre-fetched by the controller after all skip gates pass.
// Narrowed to the fields PROMPT.md Steps 3.2, 4 and 5b read so avatar, URL,
// diff_hunk and node_id bloat never enters controller state or model context.
export const fileMetadata = z.object({
  filename: z.string(), status: z.string(),
  additions: z.number(), deletions: z.number(), changes: z.number(),
  patch: z.string().optional(), previous_filename: z.string().optional(),
});
export const commitMetadata = z.object({
  sha: z.string(),
  parents: z.array(z.object({ sha: z.string() })),
  commit: z.object({ message: z.string() }),
  author: user.nullable().optional(),
});
export const reviewCommentMetadata = z.object({
  id: z.number(),
  pull_request_review_id: z.number().nullable().optional(),
  in_reply_to_id: z.number().nullable().optional(),
  path: z.string().optional(),
  line: z.number().nullable().optional(),
  start_line: z.number().nullable().optional(),
  original_line: z.number().nullable().optional(),
  side: z.string().nullable().optional(),
  commit_id: z.string().optional(),
  html_url: z.string().optional(),
  body: z.string().optional(),
  user: user.nullable(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});
export const compareMergeBaseMetadata = z.object({
  merge_base_commit: z.object({ sha: z.string() }),
});
