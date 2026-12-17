// Copyright The Linux Foundation and each contributor to LFX.
// SPDX-License-Identifier: MIT
export type Review = {
  id: number;
  state: string;
  body: string | null;
  commit_id?: string | null;
  submitted_at?: string | null;
  user: { login: string } | null;
};
export type Comment = {
  id: number;
  body?: string;
  html_url?: string;
  updated_at: string;
  user: { login: string } | null;
};
export type Event = {
  lfx_review_agent_event?: string;
  action?: string;
  number?: number;
  repository?: {
    full_name?: string;
    owner?: { login?: string };
    name?: string;
  };
  pull_request?: { number?: number; updated_at?: string };
  issue?: {
    number?: number;
    pull_request?: unknown;
    html_url?: string;
    user?: { login?: string };
  };
  comment?: {
    id?: number;
    body?: string;
    created_at?: string;
    author_association?: string;
    user?: { login?: string };
  };
};
export type Pr = {
  number: number;
  state: string;
  draft?: boolean;
  merged?: boolean;
  head: { sha: string };
  additions?: number;
  deletions?: number;
  changed_files?: number;
  review_comments?: number;
};
export const login = "lfx-one";
const marker = "<!-- lfx-review-agent:review -->";
// Keep limits and marker classification in sync with PROMPT.md.
const MAX_DIFF_LINES = 20000;
const MAX_FILES = 300;
const MAX_REVIEW_COMMENTS = 150;
export const MAX_REVIEWS = 10;
export const STALE_START_MS = 45 * 60000;
const COOLDOWN_MS = 5 * 60000;
const FIRST_REVIEW_WINDOW_DAYS = 7;

// Text used for marker matching (PROMPT.md "Read encoded markers as markers").
// Markdown code is removed first: this agent never writes a marker in code,
// while echoed or quoted text always sits there and may hold a literal or,
// from before 0.1.26, an encoded marker. Some runs posted markers
// HTML-encoded (`&lt;!-- ... --&gt;`); outside code those count as markers.
// For each line of `body`, whether it is Markdown block code: a fenced
// block (fences included) or an indented code block. Inline spans are
// handled by INLINE_SPAN below.
function codeLines(body: string): boolean[] {
  const code: boolean[] = [];
  let fence: { run: string; depth: number; item: number } | undefined;
  // Content indent of the list item the current line belongs to, 0 outside
  // one: the width of its marker line's prefix (4 for `10. `).
  let item = 0;
  let indented = false;
  let blank = true;
  let prevDepth = 0;
  for (const line of body.split("\n")) {
    if (fence) {
      // Inside a fence, only the blockquote levels that hold it are
      // containers; any further `>` is code content, so it can't close it.
      const held = line.match(new RegExp(`^(?: {0,3}> ?){${fence.depth}}`));
      if (held) {
        // In a list item the closing fence may also carry the item's content
        // indent (4 spaces for `10. `), on top of the usual 0-3.
        const rest = line.slice(held[0].length);
        const close = rest.match(new RegExp(`^ {0,${fence.item + 3}}(\`{3,}|~{3,})\\s*$`));
        // A list item's fence also ends where the item ends: at a non-blank
        // line indented less than the item's content. That line is read
        // normally below.
        if (close || !fence.item || rest.trim() === "" || rest.match(/^ */)![0].length >= fence.item) {
          prevDepth = fence.depth;
          if (close && close[1][0] === fence.run[0] && close[1].length >= fence.run.length) fence = undefined;
          blank = true;
          code.push(true);
          continue;
        }
      }
      // A fence also ends with the blockquote or list item that holds it.
      fence = undefined;
      item = 0;
    }
    // Blockquote prefixes are containers: code inside them is still code.
    const quote = line.match(/^(?: {0,3}> ?)*/)![0];
    const depth = (quote.match(/>/g) ?? []).length;
    const inner = line.slice(quote.length);
    if (depth !== prevDepth) item = 0;
    const marker = inner.match(/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/);
    if (marker) item = marker[0].length;
    else if (inner.trim() !== "" && inner.match(/^ */)![0].length < item) item = 0;
    // A fence can open a list item (`- ~~~html`, `10. ~~~html`) or sit on
    // one of its later lines, indented to the item's content.
    const open = inner.match(new RegExp(`^( {0,${item + 3}}(?:(?:[-*+]|\\d{1,9}[.)])[ \\t]+)?)(\`{3,}|~{3,})(.*)$`));
    if (open && !(open[2][0] === "`" && open[3].includes("`"))) {
      fence = { run: open[2], depth, item };
      indented = false;
      code.push(true);
      continue;
    }
    // An indented code block starts a block (after a blank line, a fence or
    // a change of blockquote level; it can't interrupt a paragraph) and runs
    // until a non-blank line with less indentation.
    const isBlank = inner.trim() === "";
    if (depth !== prevDepth) blank = true;
    prevDepth = depth;
    if (!isBlank) indented = /^(?: {4}|\t| {0,3}\t)/.test(inner) && (indented || blank);
    blank = isBlank;
    code.push(indented);
  }
  return code;
}
// An inline span closes with a backtick run of the same length, within one
// paragraph, so a stray backtick can't hide markers further down.
const INLINE_SPAN = String.raw`(?<!\`)(\`+)(?!\`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!\`)\1(?!\`)`;
export function markerText(body: string | null | undefined) {
  const lines = (body ?? "").split("\n");
  const code = codeLines(body ?? "");
  return lines.filter((_, i) => !code[i]).join("\n")
    .replace(new RegExp(INLINE_SPAN, "g"), " ")
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">");
}
// Marker values from specs/004-finding-metadata/contracts/finding-markers.md.
// Topics are checked by shape only: PROMPT.md's "Finding topics" table owns
// them, and a forged marker could name a real one anyway.
const FINDING = new RegExp(String.raw`^finding id=(r([1-9]\d*)-f[1-9]\d*) severity=(?:blocking|minor|nit|question) ` +
  String.raw`dimension=(?:correctness|security|performance|test-coverage|code-style|architecture|api-compliance|` +
  String.raw`data-privacy|data-subject-rights|data-residency|documentation) topic=[a-z0-9]+(?:-[a-z0-9]+)*$`);
const FINDING_STATUS = new RegExp(String.raw`^finding-status id=(r([1-9]\d*)-f[1-9]\d*) status=(?:superseded superseded_by=r([1-9]\d*)-f[1-9]\d*|` +
  String.raw`resolved resolution=(?:fixed|code-gone|maintainer-dismissed)|(?:partial|open) resolution=(?:` +
  String.raw`(?:declined|deferred) reason=(?:incorrect|by-design|out-of-scope|ticket|not-worth-it|unspecified)|replied|no-response|no-thread))$`);
const HEADER = /^(?:review|too-large|review-of review=(\d+)|excluded rule=[^<>\s]+)$/;
// Agent markers for `eachMarker`: escaped, literal or half-escaped (ANY), or
// literal only (LITERAL). The group is the marker text inside `<!--`/`-->`.
const ANY_MARKER = /(?:&lt;|<)!--(\s*lfx-review-agent:(?=[a-z-]+\b)[^\n]*?(?:\n\s*)?)--(?:&gt;|>)/g;
const LITERAL_MARKER = /<!--(\s*lfx-review-agent:(?=[a-z-]+\b)[^\n]*?(?:\n\s*)?)-->/g;
// A folded documentation gap's `finding` marker values (PROMPT.md, "Folded
// documentation gaps"): the only `finding` that ends a line of prose.
const FOLDED_GAP = / severity=minor dimension=documentation topic=docs-missing$/;
// Where an escaped marker sits: the review it belongs to (`review`, read from
// the body's `review-of` header when not given), whether the body is an inline
// comment, the finding IDs written more than once in the whole review, and the
// IDs the review body gives a `finding-status` line (`statuses`, read from the
// body when not given). `repair` marks the post-run repair, which converts no
// `finding` or `finding-status` marker. `posted`, for a correction, lists the
// `finding` and `finding-status` markers the posted review already carries
// literally; only those convert.
export type MarkerPlace = { review?: number; inline?: boolean; repeated?: string[]; statuses?: string[]; repair?: boolean; posted?: string[] };
// The markers matching `pattern` outside Markdown code, found with the same
// code boundaries as conversion (`eachMarker`), as `ownMarker` sees them
// (`finding id=...`).
function markersIn(body: string | null | undefined, pattern: RegExp): string[] {
  const found: string[] = [];
  eachMarker(body ?? "", pattern, (match, inner) => {
    found.push(inner.trim().slice("lfx-review-agent:".length));
    return match;
  });
  return found;
}
// The `finding` and `finding-status` IDs that occur more than once, outside
// Markdown code and escaped or not, across the bodies of one review.
export function repeatedIds(bodies: (string | null | undefined)[]): string[] {
  const seen: string[] = [], repeated: string[] = [];
  for (const body of bodies)
    for (const marker of markersIn(body, ANY_MARKER)) {
      const [, kind, id] = marker.match(/^(finding|finding-status) id=(r[1-9]\d*-f[1-9]\d*)\b/) ?? [];
      if (!id) continue;
      const key = `${kind} ${id}`;
      if (seen.includes(key)) repeated.push(key); else seen.push(key);
    }
  return repeated;
}
// The `finding` and `finding-status` markers a body carries literally, outside
// Markdown code, as `ownMarker` sees them (`finding id=...`).
export function postedMarkers(body: string | null | undefined): string[] {
  return markersIn(body, LITERAL_MARKER).filter(m => ["finding", "finding-status"].includes(m.match(/^[a-z-]+/)![0]));
}
// The IDs that review `review`'s body gives a `finding-status` line, escaped or
// not: only status markers that would convert there (see ownStatus), so a
// quoted or malformed fragment cannot vouch for an earlier finding ID.
export function statusIds(body: string | null | undefined, review: number | undefined, repeated: string[]): string[] {
  const ids: string[] = [];
  eachMarker(body ?? "", ANY_MARKER, (match, inner, at) => {
    const marker = inner.trim().slice("lfx-review-agent:".length);
    // Escaped on both sides or on neither: a half-escaped line never converts.
    if (match.startsWith("&lt;") === match.endsWith("&gt;") && ownStatus(marker, at, review, repeated))
      ids.push(marker.match(FINDING_STATUS)![1]);
    return match;
  });
  return ids;
}
type At = { line: number; whole: boolean; ends: boolean; bullet: boolean; last: boolean };
// Whether `marker` is a `finding-status` line review `n` writes: on a line of
// its own after the header lines, for an earlier review's ID, with
// `superseded_by` from this review or an earlier one, and written once.
function ownStatus(marker: string, at: At, n: number | undefined, repeated: string[]): boolean {
  const status = marker.match(FINDING_STATUS);
  return !!status && n !== undefined && at.line > 1 && Number(status[2]) < n &&
    (status[3] === undefined || Number(status[3]) <= n) && at.whole && !repeated.includes(`finding-status ${status[1]}`);
}
// Whether an escaped marker is one this review writes, where it writes it: the
// header kinds on the first line, `approval-withheld` as the second line,
// `docs-reminder`, `finding-status` and `finding` on a line of their own, and
// a folded documentation gap's `finding` at the end of a list item. An inline
// comment carries only its `finding` marker, as its last line. A finding ID must be this review's (`r<N>-f<k>`) or an
// earlier review's that the review body gives a status line, as it does for an
// item re-posted with its earlier ID; a status ID must be an earlier review's.
// Escaped text that fails a check, such as PR content the reviewer quoted
// outside code, stays escaped, so the metrics collector does not count it.
function ownMarker(marker: string, at: At, place: MarkerPlace & { repeated: string[]; statuses: string[] }): boolean {
  const n = place.review;
  if ((place.repair || place.posted) && /^finding(?:-status)?\b/.test(marker) && !place.posted?.includes(marker)) return false;
  const finding = marker.match(FINDING);
  const ownId = !!finding && n !== undefined && (Number(finding[2]) === n ||
    (Number(finding[2]) < n && place.statuses.includes(finding[1])));
  if (place.inline)
    return ownId && at.whole && at.last && !place.repeated.includes(`finding ${finding[1]}`);
  if (at.line === 0) {
    const header = marker.match(HEADER);
    return !!header && (header[1] === undefined || n === undefined || Number(header[1]) === n);
  }
  if (at.line === 1) return marker === "approval-withheld" && at.whole;
  if (marker === "docs-reminder") return at.whole;
  if (finding) return ownId && (at.whole || (at.ends && at.bullet && FOLDED_GAP.test(marker))) &&
    !place.repeated.includes(`finding ${finding[1]}`);
  return ownStatus(marker, at, n, place.repeated);
}
// `body` with each match of `pattern` outside Markdown code replaced by what
// `visit` returns for it, given the marker text (`inner`, the pattern's second
// group) and where it sits: its line, whether it ends the line or is the whole
// line, whether the line is a list item, and whether that is the last
// non-blank line. Inline code spans are
// matched first (the pattern's first group) and left alone.
function eachMarker(body: string, pattern: RegExp, visit: (match: string, inner: string, at: At) => string): string {
  const lines = body.split("\n");
  const code = codeLines(body);
  const last = lines.findLastIndex(line => line.trim() !== "");
  const spans = new RegExp(`${INLINE_SPAN}|${pattern.source}`, "g");
  const out: string[] = [];
  let run: string[] = [], start = 0;
  const flush = () => {
    if (!run.length) return;
    out.push(run.join("\n").replace(spans, (match, ticks, inner, offset: number, text: string) => {
      if (ticks) return match;
      const before = text.slice(0, offset);
      const lineStart = before.lastIndexOf("\n") + 1;
      const end = text.indexOf("\n", offset + match.length);
      const ends = text.slice(offset + match.length, end < 0 ? undefined : end).trim() === "";
      const line = start + (before.match(/\n/g)?.length ?? 0);
      const lead = text.slice(lineStart, offset);
      return visit(match, inner, { line, ends, whole: ends && lead.trim() === "", bullet: /^\s*[-*+]\s/.test(lead), last: line === last });
    }));
    run = [];
  };
  lines.forEach((line, i) => {
    if (code[i]) {
      flush();
      out.push(line);
    } else {
      if (!run.length) start = i;
      run.push(line);
    }
  });
  flush();
  return out.join("\n");
}
// `body` with each HTML-escaped agent marker outside Markdown code that this
// review writes there (see ownMarker) written literally, or null when there
// is none. Escaped text in code is quoted content and stays as it is; only
// the marker's own `&lt;!--` and `--&gt;` change.
export function literalMarkers(body: string | null | undefined, place: MarkerPlace = {}): string | null {
  if (!body?.includes("&lt;!--")) return null;
  const read = markerText(body);
  const review = place.review ?? (place.inline ? undefined :
    Number(read.split("\n")[0].match(/<!-- lfx-review-agent:review-of review=(\d+) -->/)?.[1]) || undefined);
  const repeated = place.repeated ?? repeatedIds([body]);
  const where = { review, inline: place.inline, repeated, statuses: place.statuses ?? statusIds(body, review, repeated),
    repair: place.repair, posted: place.posted };
  // An inline comment carries one marker; with more, none is its own.
  if (place.inline && markersIn(body, ANY_MARKER).length !== 1) return null;
  const fixed = eachMarker(body, /&lt;!--(\s*lfx-review-agent:(?=[a-z-]+\b)[^\n]*?(?:\n\s*)?)--&gt;/g, (match, inner, at) =>
    ownMarker(inner.trim().slice("lfx-review-agent:".length), at, where) ? `<!--${inner}-->` : match);
  return fixed === body ? null : fixed;
}
// Review IDs the reviewer's Step 7 report links for this pull request
// (`.../pull/<n>#pullrequestreview-<id>`): the reviews this run posted.
// Plain arrays, not Sets: the controller's state is saved as JSON between
// tool calls.
export function reportedReviewIds(text: string, owner: string, repo: string, number: number): number[] {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const url = new RegExp(`github\\.com/${esc(owner)}/${esc(repo)}/pull/${number}#pullrequestreview-(\\d+)`, "gi");
  return [...new Set([...text.matchAll(url)].map((m) => Number(m[1])))];
}
// Own reviews this run posted (linked in its report and absent from the
// list read before the reviewer ran) whose body carries an escaped marker,
// with the literal body. Every other review is left alone.
export function escapedNewReviews(
  after: Review[], beforeIds: number[], postedIds: number[], reviewerLogin = login,
): { id: number; body: string }[] {
  return after.flatMap((r) => {
    if (r.user?.login !== reviewerLogin || beforeIds.includes(r.id) || !postedIds.includes(r.id)) return [];
    const body = literalMarkers(r.body, { repair: true });
    return body ? [{ id: r.id, body }] : [];
  });
}

// Decodes only this agent's own bodies; other accounts' text stays as written.
function decodeOwn<T extends { body?: string | null; user: { login: string } | null }>(
  items: T[], reviewerLogin: string,
): T[] {
  return items.map((i) => i.user?.login === reviewerLogin ? { ...i, body: markerText(i.body) } : i);
}

export function readEvent(text: string): Event {
  const input = text.trim();
  let payload = input;
  if (input.startsWith("* This session was started at ")) {
    payload = input.slice(input.indexOf("\n\n") + 2).trim();
    if (payload.startsWith("```json\n")) {
      const end = payload.indexOf("\n```", 8);
      const block = JSON.parse(payload.slice(8, end));
      if ("workspace_capabilities" in block)
        payload = payload.slice(end + 4).trim();
    }
  }
  if (payload.startsWith("You just received a webhook from "))
    payload = payload.slice(payload.indexOf("```json\n"));
  const raw =
    payload.startsWith("```json\n") && payload.endsWith("\n```")
      ? payload.slice(8, -4)
      : payload;
  const value = JSON.parse(raw);
  return value.type === "text" && typeof value.text === "string"
    ? JSON.parse(value.text)
    : value;
}

export function eventDetails(event: Event, reviewerLogin = login) {
  const [fallbackOwner, fallbackRepo] = (event.repository?.full_name ?? "").split("/");
  const owner = event.repository?.owner?.login ?? fallbackOwner;
  const repo = event.repository?.name ?? fallbackRepo;
  if (owner !== "linuxfoundation" || !/^[A-Za-z0-9._-]+$/.test(repo ?? "")) return null;
  if (
    event.pull_request &&
    ["opened", "synchronize", "ready_for_review"].includes(event.action ?? "")
  ) {
    return {
      owner, repo, kind: event.action!,
      number: event.number ?? event.pull_request.number,
      time: event.pull_request.updated_at,
    };
  }
  const c = event.comment;
  if (
    event.action !== "created" ||
    !c ||
    !event.issue ||
    !(event.issue.pull_request || event.issue.html_url?.includes("/pull/")) ||
    !/^\s*@lfx-one\s+re-review\b/i.test(c.body ?? "") ||
    c.user?.login === reviewerLogin
  )
    return null;
  if (
    c.user?.login !== event.issue.user?.login &&
    c.author_association &&
    !["MEMBER", "OWNER", "COLLABORATOR"].includes(c.author_association)
  )
    return null;
  return { owner, repo, kind: "re-review", number: event.issue.number, time: c.created_at };
}

type FirstPush = {
  createdAt?: string; time?: string; comments: Comment[];
  // When the PR was last marked ready for review: undefined = not read yet,
  // null = no such event (or the read failed, see readyReadFailed).
  readyAt?: string | null; readyReadFailed?: boolean;
};
// One explicit shape for every scope, so callers can read `reason` (or
// `from` and `to`) without relying on how the compiler infers the union.
export type Scope = {
  mode: "full" | "delta" | "skip" | "undecided";
  reason?: string;
  from?: string;
  to?: string;
  // Set on a skip that the PR's last ready-for-review time could overturn:
  // the controller reads it and asks again with `readyAt`.
  needsReadyTime?: boolean;
};

// The newest `ready_for_review` event's time, or null when there is none.
// Events come oldest first, but the order is not relied on.
export function latestReadyAt(events: { event: string; created_at?: string }[]): string | null {
  let latest: string | null = null;
  for (const e of events) {
    if (e.event !== "ready_for_review" || !Number.isFinite(Date.parse(e.created_at ?? ""))) continue;
    if (latest === null || Date.parse(e.created_at!) > Date.parse(latest)) latest = e.created_at!;
  }
  return latest;
}

// A push to a PR with no own review (PROMPT.md Step 3, `synchronize`)
// starts the first review when the PR was created, or last marked ready
// for review, within the sweep's never-reviewed window: on or after the UTC
// date 7 days before the event. An older PR is skipped unless this agent
// already started or declined its first review; that recovery, or dates
// that can't be read, is left to the reviewer. The ready time is read only
// for an old PR without recovery evidence (`needsReadyTime`).
function firstPushScope(firstPush: FirstPush | undefined, reviewerLogin: string): Scope {
  const created = Date.parse(firstPush?.createdAt ?? "");
  const time = Date.parse(firstPush?.time ?? "");
  if (!firstPush || !Number.isFinite(created) || !Number.isFinite(time))
    return { mode: "undecided", reason: "check first-review window" };
  const week = new Date(time - FIRST_REVIEW_WINDOW_DAYS * 86400000).toISOString().slice(0, 10);
  const inWindow = (t: number) => new Date(t).toISOString().slice(0, 10) >= week;
  if (inWindow(created)) return { mode: "full" };
  if (firstPush.comments.some((c) => c.user?.login === reviewerLogin &&
      ["start", "abandoned", "too-large"].includes(commentClass(c))))
    return { mode: "undecided", reason: "check first-review recovery" };
  if (firstPush.readyAt === undefined)
    return {
      mode: "skip", needsReadyTime: true,
      reason: `no first review, and the PR was opened more than ${FIRST_REVIEW_WINDOW_DAYS} days ago`,
    };
  const ready = Date.parse(firstPush.readyAt ?? "");
  if (Number.isFinite(ready) && inWindow(ready)) return { mode: "full" };
  if (firstPush.readyReadFailed)
    return {
      mode: "skip",
      reason: `no first review, the PR was opened more than ${FIRST_REVIEW_WINDOW_DAYS} days ago, and the controller could not read when it was marked ready`,
    };
  return {
    mode: "skip",
    reason: `no first review, and the PR was opened and last marked ready more than ${FIRST_REVIEW_WINDOW_DAYS} days ago`,
  };
}

export function historyScope(
  kind: string, head: string, history: Review[], reviewerLogin = login, firstPush?: FirstPush,
): Scope {
  const reviews = decodeOwn(history, reviewerLogin);
  const own = reviews.filter(
    (r) => r.user?.login === reviewerLogin && r.body?.includes(marker),
  );
  const relevant = own.filter((r) =>
    ["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"].includes(
      r.state,
    ),
  );
  const terminal = own.filter(
    (r) =>
      ["APPROVED", "CHANGES_REQUESTED"].includes(r.state) ||
      (r.state === "COMMENTED" &&
        r.body?.includes("<!-- lfx-review-agent:approval-withheld -->")),
  );
  const latest = relevant.toSorted((a, b) =>
    (b.submitted_at ?? "").localeCompare(a.submitted_at ?? ""),
  )[0];
  if (kind === "opened")
    return terminal.length
      ? { mode: "skip", reason: "already reviewed" }
      : { mode: "full" };
  if (!latest)
    return kind === "synchronize" ? firstPushScope(firstPush, reviewerLogin) : { mode: "full" };
  if (kind === "re-review" && (!latest.commit_id || latest.commit_id === head))
    return { mode: "full" };
  if (latest.commit_id === head)
    return { mode: "skip", reason: "head already reviewed" };
  if (!latest.commit_id)
    return { mode: "undecided", reason: "missing prior SHA" };
  return { mode: "delta", from: latest.commit_id, to: head };
}

export function commentClass(c: Pick<Comment, "body">) {
  const body = markerText(c.body);
  for (const [kind, pattern] of [
    ["excluded", /<!-- lfx-review-agent:excluded rule=\S+ -->/],
    ["cap", /<!-- lfx-review-agent:cap -->/],
    ["debounce", /<!-- lfx-review-agent:debounce -->/],
    ["skip", /<!-- lfx-review-agent:skip comment=\d+ -->/],
    ["stalled", /<!-- lfx-review-agent:stalled -->/],
    ["too-large", /<!-- lfx-review-agent:too-large -->/],
    ["abandoned", /<!-- lfx-review-agent:abandoned review=\d+ started=\S+ -->/],
  ] as const) {
    if (pattern.test(body)) return kind;
  }
  if (!/<!-- lfx-review-agent:session review=\d+ started=\S+ -->/.test(body))
    return "other";
  const summary = [
    "<!-- lfx-review-agent:summary -->", "Questions, problems, or feedback:",
    "*➡️ This auto-review agent is a preview.",
  ].some(s => body.includes(s));
  return summary ? "summary" : "start";
}

type Eligibility = {
  action: "delegate" | "proceed" | "running" | "cooldown";
  pending?: boolean;
  summary?: Comment;
};

export function overSizeLimit(pr: Pr): boolean {
  return (pr.additions ?? 0) + (pr.deletions ?? 0) > MAX_DIFF_LINES ||
    (pr.changed_files ?? 0) > MAX_FILES ||
    (pr.review_comments ?? 0) > MAX_REVIEW_COMMENTS;
}

export function eligibility(
  kind: string,
  time: string | undefined,
  pr: Pr,
  history: Comment[],
  reviewHistory: Review[] = [],
  reviewerLogin = login,
): Eligibility {
  const comments = decodeOwn(history, reviewerLogin);
  const reviews = decodeOwn(reviewHistory, reviewerLogin);
  if (kind === "re-review" || !time || !Number.isFinite(Date.parse(time)))
    return { action: "delegate" };
  if (overSizeLimit(pr)) return { action: "delegate" };
  const own = comments
    .filter((c) => c.user?.login === reviewerLogin)
    .toSorted((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id);
  const sessions = own.filter((c) =>
    c.body?.includes("lfx-review-agent:session"),
  );
  if (sessions.length >= MAX_REVIEWS) return { action: "delegate" };
  if (own.some((c) => c.body?.includes("lfx-review-agent:excluded")))
    return { action: "delegate" };
  const age = (c: Comment) => Math.max(0, Date.parse(time) - Date.parse(c.updated_at));
  const starts = own.filter(c => commentClass(c) === "start");
  if (own.some(c => !Number.isFinite(age(c))) ||
      sessions.some(c => {
        const start = c.body?.match(/<!-- lfx-review-agent:session review=\d+ started=(\S+) -->/);
        return !start || !Number.isFinite(Date.parse(start[1]));
      }) || starts.some(c => age(c) > STALE_START_MS)) {
    return { action: "delegate" };
  }
  const live = reviews
    .filter(r => r.user?.login === reviewerLogin &&
      /<!-- lfx-review-agent:(review -->|excluded\b|too-large -->)/.test(r.body ?? "") &&
      ["APPROVED", "CHANGES_REQUESTED"].includes(r.state))
    .toSorted((a, b) => (b.submitted_at ?? "").localeCompare(a.submitted_at ?? "") || b.id - a.id)[0];
  if (starts.length) {
    return { action: live?.state === "APPROVED" ? "delegate" : "running", pending: true };
  }
  const recent = own.find(c => commentClass(c) !== "skip");
  if (kind !== "ready_for_review" && recent && age(recent) < COOLDOWN_MS &&
      !["abandoned", "stalled", "too-large"].includes(commentClass(recent))) {
    if (live?.state === "APPROVED") return { action: "delegate" };
    const summary = commentClass(recent) === "summary" ? recent : undefined;
    if (summary && !summary.html_url) return { action: "delegate" };
    const latest = reviews.filter(r => r.user?.login === reviewerLogin && r.body?.includes(marker))
      .toSorted((a, b) => (b.submitted_at ?? "").localeCompare(a.submitted_at ?? "") || b.id - a.id)[0];
    return { action: "cooldown", pending: latest?.commit_id !== pr.head.sha, summary };
  }
  return { action: "proceed" };
}
