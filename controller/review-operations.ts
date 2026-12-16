// Copyright The Linux Foundation and each contributor to LFX.
// SPDX-License-Identifier: MIT
"use agent";
import { agent, guildServiceTool, type Task } from "@guildai/agents-sdk";
import { endpoints, LfxOneGithubTools as github } from "@guildai-services/linux-foundation~lfx-one-github";
import { z } from "zod";
import { commentClass, literalMarkers, markerText, MAX_REVIEWS, overSizeLimit, postedMarkers, repeatedIds, STALE_START_MS, statusIds } from "./preflight.js";
import { commentMetadata, listItems, prMetadata, reviewMetadata } from "./metadata.js";

const inline = z.object({ path: z.string(), body: z.string() }).passthrough();
const review = z.object({
  event: z.enum(["APPROVE", "COMMENT", "REQUEST_CHANGES"]),
  body: z.string(), commit_id: z.string(), comments: z.array(inline).optional(),
});
const number = z.number().int().positive();
const timestamp = z.string().datetime();
const inputSchema = z.object({
  action: z.enum(["claim", "check", "submit", "correct", "revoke", "finish"]).describe(
    "For check, submit, correct and finish include review_number, started, the winning comment_id.",
  ),
  repo: z.string().regex(/^[a-zA-Z0-9._-]+$/), pull_number: number,
  review_number: number.optional(), started: timestamp.optional(),
  notice: z.string().optional(), comment_id: number.optional(),
  review_count: z.number().int().nonnegative().optional().describe("Ignored; accepted for older callers."),
  corrects_id: number.optional(), checked: z.string().optional(), review: review.optional(), recap: z.string().optional(),
});
function endpoint<I,O>(name: string, inputSchema: z.ZodType<I>, outputSchema: z.ZodType<O>) {
  return guildServiceTool("lfx-one-github", { owner: "linux-foundation", versionNumber: "1.0.9",
    description: endpoints[name].description, inputSchema, outputSchema,
    endpoint: { ...endpoints[name], parameterSchema: inputSchema, responseSchema: outputSchema } });
}
const summary = "\n\n---\n\n<!-- lfx-review-agent:summary -->";
const tooLargeMarker = "<!-- lfx-review-agent:too-large -->";
const create = "lfx_one_github_pulls_create_review";
const tools = {
  lfx_one_github_pulls_get: endpoint("lfx_one_github_pulls_get", github.lfx_one_github_pulls_get.inputSchema, prMetadata),
  lfx_one_github_issues_list_comments: endpoint("lfx_one_github_issues_list_comments", github.lfx_one_github_issues_list_comments.inputSchema, commentMetadata.array()),
  lfx_one_github_pulls_list_reviews: endpoint("lfx_one_github_pulls_list_reviews", github.lfx_one_github_pulls_list_reviews.inputSchema, reviewMetadata.array()),
  lfx_one_github_issues_create_comment: endpoint("lfx_one_github_issues_create_comment", github.lfx_one_github_issues_create_comment.inputSchema, commentMetadata.partial()),
  lfx_one_github_issues_update_comment: endpoint("lfx_one_github_issues_update_comment", github.lfx_one_github_issues_update_comment.inputSchema, commentMetadata.partial()),
  lfx_one_github_pulls_create_review: endpoint(create, review.extend({ owner: z.string(), repo: z.string(), pull_number: number }), reviewMetadata.partial()),
  lfx_one_github_issues_add_labels: github.lfx_one_github_issues_add_labels, lfx_one_github_issues_remove_label: github.lfx_one_github_issues_remove_label,
};
type OpsTask = Task<typeof tools>;
type ReviewRow = z.infer<typeof reviewMetadata>;
type Target = {owner: string; repo: string; pull_number: number};
async function readComments(task: OpsTask, issue: {owner: string; repo: string; issue_number: number}) {
  const rows: z.infer<typeof commentMetadata>[] = [];
  for (let page = 1;; page++) {
    const batch = listItems(await task.tools.lfx_one_github_issues_list_comments({ ...issue, page, per_page: 100 }), "issues_list_comments");
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
}

function sessionStart(body: string | undefined, prefix: string): string | undefined {
  const line = (body ?? "").split("\n", 1)[0].replaceAll("&lt;", "<").replaceAll("&gt;", ">");
  if (!line.startsWith(prefix) || !line.endsWith(" -->")) return;
  const start = line.slice(prefix.length, -4);
  if (timestamp.safeParse(start).success) return start;
}

// The highest review number in a body's session or abandoned markers, read the
// way Step 1.5 reads them: anywhere outside Markdown code, escaped or not.
function markerNumber(body: string | undefined): number | undefined {
  const found = [...markerText(body).matchAll(/<!-- lfx-review-agent:(?:session|abandoned) review=(\d+) started=\S+ -->/g)];
  if (found.length) return Math.max(...found.map(m => Number(m[1])));
}

// Checks review_number against the own comments posted before this run's
// notice. The next number is one more than the highest marker number among
// them. A start notice updated within gate B's hang limit is a running review,
// so the claim is concurrent even with the next number. When an earlier
// numbered comment was created, or a summary updated, at or after `started`,
// another run claimed or finished after the gates ran, so the claim is stale,
// even with the next number. Gate C stops most runs whose gates saw such a
// comment. A run that skipped gate C, such as `ready_for_review`, may have
// seen it and still be superseded; the pending label brings the sweep back.
// A comment without `created_at` is dated by `updated_at`, as `live` does.
// Reusing the highest number while every comment carrying it is a
// start notice, one of them running, is a concurrent claim too. Any other
// number is wrong. When a review is running, gate B should have stopped this
// run. Otherwise the gates saw that history and the reviewer miscounted, so
// it may claim again with the next number.
function reviewNumber(earlier: z.infer<typeof commentMetadata>[], n: number, started: string) {
  const numbered = earlier.flatMap(c => { const k = markerNumber(c.body); return k === undefined ? [] : [{c, k}]; });
  const next = Math.max(0, ...numbered.map(x => x.k)) + 1;
  const start = Date.parse(started);
  const live = (c: z.infer<typeof commentMetadata>) => commentClass(c) === "start" &&
    !(start - Date.parse(c.updated_at ?? c.created_at ?? "") > STALE_START_MS);
  const running = numbered.some(x => live(x.c));
  const late = numbered.some(x => !(Date.parse(x.c.created_at ?? x.c.updated_at ?? "") < start) ||
    (commentClass(x.c) === "summary" && !(Date.parse(x.c.updated_at ?? x.c.created_at ?? "") < start)));
  if (n === next) return {verdict: running ? "concurrent" : late ? "stale" : "ok", next};
  const reused = numbered.filter(x => x.k === n);
  if (n === next - 1 && reused.every(x => commentClass(x.c) === "start") && reused.some(x => live(x.c)))
    return {verdict: "concurrent", next};
  if (late) return {verdict: "stale", next};
  return {verdict: running ? "concurrent" : "renumber", next};
}

// Withdraws this run's start notice. The pending label, when given, goes on
// first, so a sweep comes back if no run ends up owning the review, even when
// the rewrite below fails. A 5xx rewrite failure is retried once.
async function withdraw(task: OpsTask, issue: {owner: string; repo: string; issue_number: number}, label: "lfx-review-agent-pending" | undefined,
    comment_id: number, body: string, warnings: string[]) {
  let labelled = true;
  if (label) {
    try { await task.tools.lfx_one_github_issues_add_labels({ ...issue, labels: [label] }); }
    catch { labelled = false; warnings.push("Pending label could not be added"); }
  }
  const rewrite = { owner: issue.owner, repo: issue.repo, comment_id, body };
  let failure: string | undefined;
  try { await task.tools.lfx_one_github_issues_update_comment(rewrite); } catch (error) { failure = String(error); }
  if (failure && /\b5\d\d\b/.test(failure)) {
    failure = undefined;
    try { await task.tools.lfx_one_github_issues_update_comment(rewrite); } catch (error) { failure = String(error); }
  }
  if (failure) throw Error(labelled ? failure : "Withdrawing the start notice and pending label both failed");
}

// Step 1.5's attempt_count over the own comments posted before this run's
// notice: comments with a session marker, less stale starts with no published
// review. A stale start (review=N, started=T) has one when an own review
// carries `review-of review=N`, or has no review-of marker and was submitted
// from T until the next own session or abandoned marker's `started`.
function countAttempts(earlier: z.infer<typeof commentMetadata>[], reviews: ReviewRow[], login: string, started: string) {
  const at = Date.parse(started);
  const marks = earlier.flatMap(c => [...markerText(c.body).matchAll(/<!-- lfx-review-agent:(?:session|abandoned) review=\d+ started=(\S+) -->/g)]
    .map(m => Date.parse(m[1])));
  const published = reviews.flatMap(r => {
    const text = markerText(r.body);
    const own = r.user?.login === login && (text.includes("<!-- lfx-review-agent:review -->") ||
      (text.includes(tooLargeMarker) && text.includes("<!-- lfx-review-agent:review-of ")));
    return own ? [{text, at: Date.parse(r.submitted_at ?? "")}] : [];
  });
  const sessions = earlier.filter(c => ["start", "summary"].includes(commentClass(c)));
  const abandoned = sessions.filter(c => {
    if (commentClass(c) !== "start" || !(at - Date.parse(c.updated_at ?? c.created_at ?? "") > STALE_START_MS)) return false;
    const m = markerText(c.body).match(/<!-- lfx-review-agent:session review=(\d+) started=(\S+) -->/);
    const t = Date.parse(m?.[2] ?? "");
    const next = Math.min(Infinity, ...marks.filter(x => x > t));
    return !published.some(r => r.text.includes(`<!-- lfx-review-agent:review-of review=${m?.[1]} -->`) ||
      (!r.text.includes("<!-- lfx-review-agent:review-of ") && r.at >= t && r.at < next));
  });
  return sessions.length - abandoned.length;
}

async function attemptCount(task: OpsTask, pr: Target, login: string, earlier: z.infer<typeof commentMetadata>[], started: string) {
  const rows: ReviewRow[] = [];
  for (let page = 1;; page++) {
    const batch = listItems(await task.tools.lfx_one_github_pulls_list_reviews({ ...pr, page, per_page: 100 }), "pulls_list_reviews");
    rows.push(...batch);
    if (batch.length < 100) return countAttempts(earlier, rows, login, started);
  }
}

// A claim result, with label warnings only when there are any.
function claimResult(result: Record<string, unknown>, warnings: string[]) {
  if (warnings.length) result.warnings = warnings;
  return result;
}

// The review body and each inline comment body, with the escaped markers that
// review `n` writes there written literally. Other escaped marker text, such
// as PR content the reviewer quoted, stays escaped.
function literalReview(r: z.infer<typeof review>, n: number | undefined): z.infer<typeof review> {
  const repeated = repeatedIds([r.body, ...(r.comments ?? []).map(c => c.body)]);
  const statuses = statusIds(r.body, n, repeated);
  const out = { ...r, body:literalMarkers(r.body, {review:n, repeated, statuses}) ?? r.body };
  if (r.comments) out.comments = r.comments.map(c => ({ ...c, body:literalMarkers(c.body, {review:n, inline:true, repeated, statuses}) ?? c.body }));
  return out;
}

function validateNotice(body: string, marker: string) {
  if (markerText(body).slice(marker.length).includes("lfx-review-agent:") || commentClass({body}) !== "start" ||
      !markerText(body + summary).endsWith(summary))
    throw Error("Unexpected workflow state in the start notice");
}

function reviewOnlyRepo(owner: string, repo: string, list: string | undefined): boolean {
  const entries = (list ?? "").trim().toLowerCase();
  if (!entries || entries === "none") return false;
  const fullName = (owner + "/" + repo).toLowerCase();
  return entries.split(",").some(entry => {
    const name = entry.trim();
    return (name.includes("/") ? name : "linuxfoundation/" + name) === fullName;
  });
}

async function reviewState(task: OpsTask, pr: Target, login: string, marker: string, started: number, correcting?: number) {
  let original: ReviewRow | undefined, submitted: ReviewRow | undefined, live: ReviewRow | undefined;
  let excluded = false, sizeReview: ReviewRow | undefined;
  for (let page = 1;; page++) {
    const batch = listItems(await task.tools.lfx_one_github_pulls_list_reviews({ ...pr, page, per_page: 100 }), "pulls_list_reviews");
    batch.forEach(row => {
      if (row.user?.login !== login) return;
      const body = markerText(row.body);
      if (body.split("\n")[0].includes(marker)) {
        original ??= row;
        submitted = row;
      }
      if (Date.parse(row.submitted_at ?? "") >= started) {
        if (body.includes("<!-- lfx-review-agent:excluded ")) excluded = true;
        if (body.includes(tooLargeMarker) && row.id !== correcting) sizeReview = row;
      }
      if (["APPROVED", "CHANGES_REQUESTED"].includes(row.state) &&
          /<!-- lfx-review-agent:(review -->|excluded\b|too-large -->)/.test(body) &&
          (!live || (row.submitted_at ?? "") > (live.submitted_at ?? "") ||
            (row.submitted_at === live.submitted_at && row.id > live.id))) live = row;
    });
    if (batch.length < 100) return {original, submitted, live, excluded, sizeReview};
  }
}

function reviewResult(status: string, row: ReviewRow, event?: z.infer<typeof review>["event"]) {
  const expected = event && {COMMENT:"COMMENTED", APPROVE:"APPROVED", REQUEST_CHANGES:"CHANGES_REQUESTED"}[event];
  return {status, verified:expected ? row.state === expected : undefined,
    review:{id:row.id, state:row.state, commit_id:row.commit_id, html_url:row.html_url,
      body:row.state === "COMMENTED" && row.state !== expected ? row.body : undefined}};
}

async function operate(input: z.infer<typeof inputSchema>, task: OpsTask) {
  const login = task.env.REVIEWER_LOGIN;
  if (!login) throw Error("REVIEWER_LOGIN is required");
  const { action, repo, pull_number } = input;
  let payload = input.review && literalReview(input.review, input.review_number);
  const target = { owner: "linuxfoundation", repo };
  const pr = { ...target, pull_number };
  const issue = { ...target, issue_number: pull_number };
  const warnings: string[] = [];
  const label = "lfx-review-agent-pending";
  if (action === "revoke") {
    if (!payload || payload.event !== "REQUEST_CHANGES" || payload.comments?.length ||
        !/^<!-- lfx-review-agent:(too-large|excluded rule=[^<>\s]+) -->\n/.test(payload.body))
      throw Error("Expected an exclusion or size revocation");
    const current = await task.tools.lfx_one_github_pulls_get(pr);
    if (current.state !== "open" || current.head.sha !== payload.commit_id) throw Error("PR changed; recheck the approval guard");
    return await task.tools.lfx_one_github_pulls_create_review({ ...pr, ...payload });
  }
  if (!input.review_number || !input.started) throw Error("Missing session marker");
  const prefix = `<!-- lfx-review-agent:session review=${input.review_number} started=`;
  const marker = prefix + input.started + " -->";
  if (action === "claim") {
    if (input.notice?.split("\n")[0] !== marker) throw Error("Incorrect start notice marker");
    // Allow one minute of skew between GitHub and the operations runtime.
    if (Date.parse(input.started) > Date.now() + 60_000) throw Error("Review start is in the future");
    validateNotice(input.notice, marker);
    const posted = await task.tools.lfx_one_github_issues_create_comment({ ...issue, body: input.notice });
    if (posted.user?.login !== login) throw Error(`Unexpected start notice author: got ${posted.user?.login ?? "(missing)"}, expected ${login}`);
    let rows, matching, same, id;
    try {
      rows = await readComments(task, issue);
      matching = rows.filter(c => c.user?.login === login && sessionStart(c.body, prefix) !== undefined);
      same = matching.filter(c => sessionStart(c.body, prefix) === input.started);
      id = posted.id ?? (same.length === 1 ? same[0].id : undefined);
      if (!id) throw Error("Cannot identify the posted start notice");
    } catch (error) {
      const message = String(error);
      try { await task.tools.lfx_one_github_issues_add_labels({ ...issue, labels: [label] }); } catch { throw Error("Ownership check and pending label both failed"); }
      throw Error(message);
    }
    const earlier = rows.filter(c => c.user?.login === login && c.id < id);
    const number = reviewNumber(earlier, input.review_number, input.started);
    const superseded = `<!-- lfx-review-agent:superseded review=${input.review_number} -->\n`;
    // A miscounted history may hide the attempt cap too, so recheck gate A
    // before renumbering. Like a sweep's gate A stop, this removes the label.
    // When the review list cannot be read, withdraw as for any non-owner claim.
    let attempts = 0;
    if (number.verdict === "renumber") {
      try { attempts = await attemptCount(task, pr, login, earlier, input.started); }
      catch (error) {
        const message = String(error);
        await withdraw(task, issue, label, id, superseded + "The review history could not be read to check the review limit.", warnings);
        throw Error(message);
      }
    }
    if (attempts >= MAX_REVIEWS) {
      await withdraw(task, issue, undefined, id, superseded + `This pull request already had ${MAX_REVIEWS} auto-reviews, the maximum for this automation. Further review should be manual.`, warnings);
      try { await task.tools.lfx_one_github_issues_remove_label({ ...issue, name: label }); }
      catch (error) { if (!/\b404\b/.test(String(error))) warnings.push("Pending label removal failed"); }
      return claimResult({ status: "capped" }, warnings);
    }
    if (number.verdict === "renumber") {
      await withdraw(task, issue, label, id, superseded + `This start notice had the wrong review number; review ${number.next} follows.`, warnings);
      return claimResult({ status: "renumber", review_number: number.next }, warnings);
    }
    if (number.verdict === "stale") {
      await withdraw(task, issue, label, id, superseded + "Another review started or finished while this run checked the pull request.", warnings);
      return claimResult({ status: "superseded" }, warnings);
    }
    if (number.verdict === "concurrent" || matching.some(c => c.id < id)) {
      await withdraw(task, issue, label, id, superseded + "A concurrent review is already running.", warnings);
      return claimResult({ status: "superseded" }, warnings);
    }
    try { await task.tools.lfx_one_github_issues_add_labels({ ...issue, labels: [label] }); } catch { warnings.push("Pending label could not be added"); }
    return { status: "owner", next: "Run Step 4 before checking submission. List the rule-file locations at base_sha, read applicable rules, reconcile review comments, and check changed user-facing behavior for a documentation reminder.", comment_id: id, url: posted.html_url ?? same.find(c => c.id === id)?.html_url, warnings };
  }
  const rows = await readComments(task, issue);
  const own = rows.filter(c => c.user?.login === login);
  const starts = own.filter(c => sessionStart(c.body, prefix) !== undefined).sort((a,b) => a.id-b.id);
  const notice = starts[0];
  if (!notice || notice.id !== input.comment_id || sessionStart(notice.body, prefix) !== input.started)
    throw Error("This run does not own the review notice");
  const reviewMarker = `<!-- lfx-review-agent:review-of review=${input.review_number} -->`;
  const sizeReviewMarker = tooLargeMarker + " " + reviewMarker;
  const noticeTime = Date.parse(notice.created_at ?? "");
  // Without a GitHub timestamp, include all history so earlier revocations and exclusions remain visible.
  const started = Math.min(Date.parse(input.started), Number.isFinite(noticeTime) ? noticeTime : 0);
  const correcting = action === "correct" && payload?.event === "REQUEST_CHANGES" ? input.corrects_id : undefined;
  const history = await reviewState(task, pr, login, reviewMarker, started, correcting);
  const {original, submitted, live} = history;
  const liveHeader = markerText(live?.body).split("\n")[0];
  const otherSizeReview = live?.state === "CHANGES_REQUESTED" &&
    Date.parse(live.submitted_at ?? "") >= started && liveHeader.startsWith(tooLargeMarker) &&
    !liveHeader.includes(reviewMarker) ? live : undefined;
  if (action === "finish") {
    if (!submitted?.commit_id || !input.recap?.trim()) throw Error("Missing submitted review or recap");
    let effectiveReview = submitted;
    if (markerText(submitted.body).split("\n")[0] === sizeReviewMarker && submitted.state !== "CHANGES_REQUESTED") {
      if (submitted.state !== "COMMENTED" || !otherSizeReview)
        throw Error("GitHub did not record the size revocation as CHANGES_REQUESTED");
      effectiveReview = otherSizeReview;
    }
    const original = notice.body!.split(summary)[0];
    validateNotice(original, marker);
    const recapPrefix = original + summary;
    const body = recapPrefix + "\n" + input.recap;
    const normalizedPrefix = markerText(recapPrefix);
    const normalized = markerText(body);
    if (!normalized.startsWith(normalizedPrefix) || normalized.slice(normalizedPrefix.length).includes("lfx-review-agent:"))
      throw Error("Unexpected workflow marker in the recap");
    await task.tools.lfx_one_github_issues_update_comment({ ...target, comment_id: notice.id,
      body });
    try { await task.tools.lfx_one_github_issues_remove_label({ ...issue, name: label }); }
    catch (error) { if (!/\b404\b/.test(String(error))) warnings.push("Pending label removal failed"); }
    let needsReview = true;
    try { needsReview = (await task.tools.lfx_one_github_pulls_get(pr)).head.sha !== submitted.commit_id; }
    catch { warnings.push("Could not check the latest commit"); }
    if (needsReview) {
      try { await task.tools.lfx_one_github_issues_add_labels({ ...issue, labels: [label] }); }
      catch { warnings.push("Could not restore pending label"); }
    }
    return { needsReview, warnings, comment_url: notice.html_url, review_url: effectiveReview.html_url };
  }
  // A correction converts only the finding markers the posted review already
  // carries literally. `correct` sends no inline comments, so the repeated-ID
  // check that kept a quoted marker escaped at submit cannot see them again.
  const literal = postedMarkers(original?.body);
  if (action === "correct" && input.review)
    payload = { ...input.review, body: literalMarkers(input.review.body, {review:input.review_number, posted:literal}) ?? input.review.body };
  const originalBody = literalMarkers(original?.body, {review:input.review_number, posted:literal}) ?? original?.body;
  const rawSizeBody = payload?.body.startsWith(tooLargeMarker + "\n");
  const revokeForSize = payload?.event === "REQUEST_CHANGES" && (rawSizeBody ||
    (action === "correct" && payload.body === originalBody && markerText(payload.body).split("\n")[0] === sizeReviewMarker));
  if (action === "correct") {
    const correctingSize = markerText(original?.body).split("\n")[0] === sizeReviewMarker;
    const correctedBody = rawSizeBody ? payload?.body.replace(tooLargeMarker, sizeReviewMarker) : payload?.body;
    if (!original || original.id !== input.corrects_id || original.state !== "COMMENTED" ||
        !payload || payload.event === "COMMENT" || payload.comments?.length ||
        ((!revokeForSize || correctingSize) && (payload.commit_id !== original.commit_id || correctedBody !== originalBody)) ||
        markerText(original.body).includes("<!-- lfx-review-agent:approval-withheld -->"))
      throw Error("Correction requires the original commented review and its unchanged body and commit");
    if (submitted && submitted.id !== original.id) {
      if (submitted?.state !== (payload.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED"))
        throw Error("Correction already attempted; verify the posted verdict");
      return reviewResult("already_submitted", submitted, payload.event);
    }
  } else if (submitted) return reviewResult("already_submitted", submitted, payload?.event);
  const current = await task.tools.lfx_one_github_pulls_get(pr);
  const excluded = history.excluded || own.some(c => commentClass(c) === "excluded");
  const sizeRevoked = !!history.sizeReview;
  const reviewOnly = reviewOnlyRepo(target.owner, repo, task.env.REVIEW_ONLY_REPOS);
  const snapshot = {author_association:current.author_association, state:current.state, merged:current.merged, head:{sha:current.head.sha},
    base:{ref:current.base.ref, sha:current.base.sha}, additions:current.additions, deletions:current.deletions,
    changed_files:current.changed_files, review_comments:current.review_comments};
  const checked = JSON.stringify([snapshot, excluded, reviewOnly, sizeRevoked, live?.state ?? null]);
  if (action === "check" || checked !== input.checked)
    return {status:"checked", checked, pr:snapshot, excluded, reviewOnly, sizeRevoked,
      sizeReviewUrl:(otherSizeReview ?? history.sizeReview)?.html_url, liveVerdict:live?.state ?? null};
  if (!payload || current.state !== "open" || current.merged || excluded) throw Error("Closed, merged or excluded PR: do not submit");
  if (payload.event === "APPROVE") {
    if (!["MEMBER", "OWNER"].includes(current.author_association ?? "")) throw Error("Approval requires an organization member or owner");
    if (reviewOnly) throw Error("Review-only repository: apply Step 5a.1 to withhold approval");
    if (overSizeLimit(current) || sizeRevoked) throw Error("PR became too large: apply the Step 5c approval guard");
  }
  let body = payload.body;
  if (revokeForSize || (action === "submit" && body.startsWith(tooLargeMarker))) {
    if (!revokeForSize || payload.comments?.length ||
        !overSizeLimit(current) || sizeRevoked || current.head.sha !== payload.commit_id)
      throw Error("Recheck the gate A1 revocation against the current PR and reviews");
    if (rawSizeBody) body = body.replace(tooLargeMarker, sizeReviewMarker);
  }
  if (body.split("\n")[0] !== (revokeForSize ? sizeReviewMarker : "<!-- lfx-review-agent:review --> " + reviewMarker)) throw Error("Missing review-of marker");
  if (current.head.sha !== payload.commit_id && (payload.event === "APPROVE" || markerText(body).includes("<!-- lfx-review-agent:approval-withheld -->")))
    throw Error("New commits arrived; apply the moved-head rules before submitting");
  const posted = await task.tools.lfx_one_github_pulls_create_review({ ...pr, ...payload, body });
  const complete = reviewMetadata.safeParse(posted);
  if (complete.success && posted.html_url && posted.commit_id === payload.commit_id && posted.user?.login === login &&
      markerText(posted.body).split("\n")[0].includes(reviewMarker))
    return reviewResult("submitted", complete.data, payload.event);
  if (posted.user?.login && posted.user.login !== login)
    throw Error(`Unexpected review author: got ${posted.user.login}, expected ${login}`);
  const reread = (await reviewState(task, pr, login, reviewMarker, started)).submitted;
  if (!reread || reread.id === original?.id || (posted.id && reread.id !== posted.id))
    throw Error("Review write could not be verified; recover with check before retrying");
  return reviewResult("submitted", reread, payload.event);
}

async function run(input: z.infer<typeof inputSchema>, task: OpsTask) {
  const result = await operate(input, task);
  return { text: JSON.stringify(result) };
}
export default agent({ inputSchema, outputSchema: z.object({text:z.string()}), tools, run });
