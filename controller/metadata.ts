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

// Guild returns a tool result over about 73,000 characters as a projected
// object, `{_meta: {projected: true, totalItems}, items}`, instead of the
// array, and does not enforce the response schema. Unwrap it here. Ownership
// and gates are decided from these lists, so a projected list missing items
// is a failed read, never a shorter list. totalItems counts the one page the
// tool returned, so the caller's page-full check still works.
export type ListResult<T> = T[] | { _meta: { projected: true; totalItems: number }; items: T[] };
export function listItems<T>(result: ListResult<T>, tool: string): T[] {
  if (Array.isArray(result)) return result;
  const { _meta: meta, items } = (result ?? {}) as Partial<{ _meta: Partial<{ projected: unknown; totalItems: unknown }>; items: unknown }>;
  if (meta?.projected !== true || !Array.isArray(items))
    throw Error(`${tool} returned an unexpected list shape`);
  if (items.length !== meta.totalItems)
    throw Error(`${tool} returned a projected list with ${items.length} of ${String(meta.totalItems)} items`);
  return items as T[];
}
