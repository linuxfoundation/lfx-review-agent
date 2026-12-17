// Copyright The Linux Foundation and each contributor to LFX.
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import {
  commentClass,
  eligibility,
  escapedNewReviews,
  literalMarkers,
  markerText,
  reportedReviewIds,
  eventDetails,
  historyScope,
  latestReadyAt,
  login,
  readEvent,
  postedMarkers,
  repeatedIds,
  statusIds,
} from "../dist/preflight.js";
const canSkipScope = (...args) => eligibility(...args).action === "proceed";

test("webhook payload survives the Guild chat JSON envelope and preamble", () => {
  const payload = { action: "opened", number: 15 };
  const wrapped = JSON.stringify({
    type: "text",
    text: JSON.stringify(payload),
  });
  assert.deepEqual(readEvent(JSON.stringify(payload)), payload);
  assert.deepEqual(
    readEvent(
      '* This session was started at 01:00.\n\n```json\n{"workspace_capabilities":{}}\n```\n\n{\n"action": "opened",\n\n"number": 15\n}',
    ),
    payload,
  );
  assert.deepEqual(
    readEvent(
      '* This session was started at 01:00.\n\n```json\n{"workspace_capabilities":{}}\n```\n\n' +
        JSON.stringify(payload),
    ),
    payload,
  );
  assert.deepEqual(
    readEvent(
      "* This session was started at 01:00.\n\n```json\n" + wrapped + "\n```",
    ),
    payload,
  );
  assert.throws(() => readEvent("not a webhook payload"), SyntaxError);
});
test("default webhook prompt yields its full payload", () => {
  const payload = { action: "opened", number: 15, pull_request: { body: "```json\n{}\n```" } };
  const prompt = `\nYou just received a webhook from lfx-one-github. The webhook is of event "pull_request"\nand the action is "opened". The payload is:\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n`;
  assert.deepEqual(readEvent(prompt), payload);
});
const marked = (state, sha = "a", extra = {}) => ({
  id: 1,
  state,
  commit_id: sha,
  submitted_at: "2026-11-04T00:00:00Z",
  user: { login },
  body: "<!-- lfx-review-agent:review -->",
  ...extra,
});
const pr = { number: 15, state: "open", head: { sha: "a" } };
const event = {
  repository: { full_name: "linuxfoundation/lfx-test" },
  action: "created",
  issue: { number: 15, pull_request: {}, user: { login: "author" } },
  comment: {
    body: "@lfx-one re-review",
    user: { login: "author" },
    created_at: "2026-11-04T01:00:00Z",
  },
};
test("explicit request permits the PR author and rejects own or ordinary comments", () => {
  assert.equal(eventDetails(event).kind, "re-review");
  assert.equal(
    eventDetails({ ...event, comment: { ...event.comment, user: { login } } }),
    null,
  );
  assert.equal(
    eventDetails({
      ...event,
      comment: { ...event.comment, body: "looks good" },
    }),
    null,
  );
  assert.equal(
    eventDetails({
      ...event,
      comment: {
        ...event.comment,
        user: { login: "outsider" },
        author_association: "NONE",
      },
    }),
    null,
  );
  assert.equal(
    eventDetails({
      ...event,
      repository: { full_name: "other-org/lfx-test" },
    }),
    null,
  );
});
test("unknown commenter association proceeds for authenticated history resolution", () => {
  assert.equal(
    eventDetails({
      ...event,
      comment: { ...event.comment, user: { login: "unknown" } },
    }).kind,
    "re-review",
  );
});
test("same HEAD skips automatic review but explicit re-review is full scope", () => {
  const reviews = [marked("APPROVED")];
  assert.equal(historyScope("synchronize", "a", reviews).mode, "skip");
  assert.equal(historyScope("re-review", "a", reviews).mode, "full");
  assert.deepEqual(historyScope("synchronize", "b", reviews), {
    mode: "delta",
    from: "a",
    to: "b",
  });
});
test("dismissed and partial reviews advance scope independently of the verdict", () => {
  const reviews = [
    marked("APPROVED"),
    marked("DISMISSED", "b", { id: 2, submitted_at: "2026-11-04T00:01:00Z" }),
  ];
  assert.equal(historyScope("synchronize", "b", reviews).mode, "skip");
  reviews.push(
    marked("COMMENTED", "c", { id: 3, submitted_at: "2026-11-04T00:02:00Z" }),
  );
  assert.deepEqual(historyScope("synchronize", "d", reviews), {
    mode: "delta",
    from: "c",
    to: "d",
  });
  assert.equal(
    historyScope("ready_for_review", "x", [
      marked("DISMISSED", undefined, { commit_id: undefined }),
    ]).mode,
    "undecided",
  );
});
test("other tools using the same account do not count as own reviews", () => {
  assert.equal(
    historyScope("opened", "a", [
      marked("APPROVED", "a", { body: "another tool" }),
    ]).mode,
    "full",
  );
  assert.equal(
    historyScope("opened", "a", [
      marked("APPROVED", "a", { user: { login: "other" } }),
    ]).mode,
    "full",
  );
  assert.equal(historyScope("opened", "a", [marked("COMMENTED")]).mode, "full");
  assert.equal(
    historyScope("opened", "a", [
      marked("COMMENTED", "a", {
        body: "<!-- lfx-review-agent:review --> <!-- lfx-review-agent:approval-withheld -->",
      }),
    ]).mode,
    "skip",
  );
});
test("a push with no own review starts a first review only within the sweep's 7-day window", () => {
  for (const kind of ["opened", "ready_for_review", "re-review"])
    assert.deepEqual(historyScope(kind, "a", []), { mode: "full" }, kind);
  const time = "2026-11-16T18:45:00Z";
  const push = (createdAt, comments = [], at = time) =>
    historyScope("synchronize", "a", [], login, { createdAt, time: at, comments }).mode;
  // The window is by UTC date, like the sweep's `created:>=<week>`.
  assert.equal(push("2026-11-14T20:26:24Z"), "full");
  assert.equal(push("2026-11-09T00:00:00Z"), "full");
  assert.equal(push("2026-11-08T23:59:59Z"), "skip");
  assert.match(
    historyScope("synchronize", "a", [], login, { createdAt: "2026-11-01T00:00:00Z", time, comments: [] }).reason,
    /more than 7 days/,
  );
  // An older PR still recovers a first review this agent started or declined.
  const own = (body) => ({ id: 5, body, updated_at: time, user: { login } });
  const old = "2026-11-01T00:00:00Z";
  assert.equal(push(old, [own("<!-- lfx-review-agent:session review=1 started=2026-11-15T00:00:00Z -->")]), "undecided");
  assert.equal(push(old, [own("<!-- lfx-review-agent:abandoned review=1 started=2026-11-15T00:00:00Z -->")]), "undecided");
  assert.equal(push(old, [own("<!-- lfx-review-agent:too-large -->\n@a too large")]), "undecided");
  assert.equal(push(old, [own("&lt;!-- lfx-review-agent:too-large --&gt;")]), "undecided");
  // Other accounts' markers and quoted markers are not evidence.
  assert.equal(push(old, [{ ...own("<!-- lfx-review-agent:too-large -->"), user: { login: "other" } }]), "skip");
  assert.equal(push(old, [own("`<!-- lfx-review-agent:too-large -->`")]), "skip");
  assert.equal(push(old, [own("<!-- lfx-review-agent:debounce -->")]), "skip");
  // Missing or unreadable dates leave the decision to the reviewer.
  assert.equal(historyScope("synchronize", "a", []).mode, "undecided");
  assert.equal(push(undefined), "undecided");
  assert.equal(push("not a date"), "undecided");
  assert.equal(push(old, [], ""), "undecided");
});
test("an old never-reviewed PR is measured from when it was last marked ready", () => {
  const time = "2026-11-16T18:45:00Z";
  const old = "2026-10-01T00:00:00Z";
  const scope = (extra) => historyScope("synchronize", "a", [], login, { createdAt: old, time, comments: [], ...extra });
  // Without the ready time, an old PR asks the controller to read it.
  assert.deepEqual(scope({}), {
    mode: "skip", needsReadyTime: true,
    reason: "no first review, and the PR was opened more than 7 days ago",
  });
  // Marked ready inside the window (same UTC-date rule as created_at).
  assert.deepEqual(scope({ readyAt: "2026-11-14T20:26:24Z" }), { mode: "full" });
  assert.equal(scope({ readyAt: "2026-11-09T00:00:00Z" }).mode, "full");
  // Marked ready before the window, never marked ready, or unreadable.
  for (const extra of [{ readyAt: "2026-11-08T23:59:59Z" }, { readyAt: null }, { readyAt: "not a date" }]) {
    const s = scope(extra);
    assert.equal(s.mode, "skip", JSON.stringify(extra));
    assert.equal(s.needsReadyTime, undefined, JSON.stringify(extra));
    assert.match(s.reason, /opened and last marked ready more than 7 days ago/, JSON.stringify(extra));
  }
  const failed = scope({ readyAt: null, readyReadFailed: true });
  assert.equal(failed.mode, "skip");
  assert.match(failed.reason, /could not read when it was marked ready/);
  // A recent PR never needs the ready time.
  assert.deepEqual(historyScope("synchronize", "a", [], login, { createdAt: "2026-11-15T00:00:00Z", time, comments: [] }), { mode: "full" });
});
test("latestReadyAt takes the newest ready_for_review event and ignores the rest", () => {
  const ev = (event, created_at) => ({ event, created_at });
  assert.equal(latestReadyAt([]), null);
  assert.equal(latestReadyAt([ev("labeled", "2026-11-01T00:00:00Z"), ev("convert_to_draft", "2026-11-15T00:00:00Z")]), null);
  assert.equal(latestReadyAt([
    ev("ready_for_review", "2026-10-02T00:00:00Z"),
    ev("convert_to_draft", "2026-10-05T00:00:00Z"),
    ev("ready_for_review", "2026-11-14T20:26:24Z"),
    ev("review_requested", "2026-11-15T00:00:00Z"),
  ]), "2026-11-14T20:26:24Z");
  // Order does not matter, and entries without a usable time are skipped.
  assert.equal(latestReadyAt([
    ev("ready_for_review", "2026-11-14T20:26:24Z"),
    ev("ready_for_review", "2026-10-02T00:00:00Z"),
    { event: "ready_for_review" },
    ev("ready_for_review", "garbage"),
  ]), "2026-11-14T20:26:24Z");
});
test("HTML-encoded own markers count as markers; other logins still do not", () => {
  const encode = (s) => s.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const review = encode("<!-- lfx-review-agent:review --> <!-- lfx-review-agent:review-of review=1 -->");
  assert.deepEqual(historyScope("synchronize", "b", [marked("CHANGES_REQUESTED", "a", { body: review })]), {
    mode: "delta", from: "a", to: "b",
  });
  assert.equal(
    historyScope("synchronize", "b", [marked("CHANGES_REQUESTED", "a", { body: review, user: { login: "other" } })]).mode,
    "undecided",
  );
  const time = "2026-11-04T01:00:00Z";
  const start = encode("<!-- lfx-review-agent:session review=2 started=2026-11-04T00:58:00Z -->");
  const own = (body) => ({ id: 2, body, updated_at: "2026-11-04T00:58:30Z", user: { login }, html_url: "https://example.test/c" });
  const prB = { ...pr, head: { sha: "b" } };
  assert.equal(eligibility("synchronize", time, prB, [own(start)]).action, "running");
  assert.equal(
    eligibility("synchronize", time, prB, [own(start + encode("\n<!-- lfx-review-agent:summary -->"))]).action,
    "cooldown",
  );
  // Markdown code is never a marker, literal or encoded, in any code form.
  const summary = start + "\n<!-- lfx-review-agent:summary -->\n";
  for (const quoted of [
    "Changed: `&lt;!-- lfx-review-agent:stalled --&gt;`",
    "Quoted: `<!-- lfx-review-agent:stalled -->`",
    "Quoted: `` a`b <!-- lfx-review-agent:stalled --> ``",
    "Quoted: `first line\n&lt;!-- lfx-review-agent:stalled --&gt;`",
    "```text\n&lt;!-- lfx-review-agent:skip comment=1 --&gt;\n```",
    "~~~\n<!-- lfx-review-agent:too-large -->\n~~~",
    "````md\n```\n&lt;!-- lfx-review-agent:abandoned review=1 started=x --&gt;\n````",
    "```text\n&lt;!-- lfx-review-agent:too-large --&gt;",
    "\n    &lt;!-- lfx-review-agent:stalled --&gt;",
    "\n\t<!-- lfx-review-agent:stalled -->",
    "> ```\n> &lt;!-- lfx-review-agent:stalled --&gt;\n> ```",
    ">\n>     &lt;!-- lfx-review-agent:stalled --&gt;",
    // A `>` line inside a fence is code content, not a closing fence.
    "```\n> ```\n&lt;!-- lfx-review-agent:stalled --&gt;\n```",
    "> ~~~\n> > ~~~\n> &lt;!-- lfx-review-agent:stalled --&gt;\n> ~~~",
  ]) {
    assert.equal(eligibility("synchronize", time, prB, [own(summary + quoted)]).action, "cooldown", quoted);
  }
  // A stray backtick does not hide a marker in a later paragraph.
  assert.equal(eligibility("synchronize", time, prB, [own(start + "\nRun `x\n\n" + encode("<!-- lfx-review-agent:summary -->"))]).action, "cooldown");
  // Indentation that continues a paragraph is not code, and a fence ends with
  // the blockquote that holds it.
  for (const body of [
    start + "\nSee below\n    " + encode("<!-- lfx-review-agent:summary -->"),
    start + "\n> ```\n> x\n\n" + encode("<!-- lfx-review-agent:summary -->"),
  ]) {
    assert.equal(eligibility("synchronize", time, prB, [own(body)]).action, "cooldown", body);
  }
  assert.equal(
    historyScope("synchronize", "b", [marked("CHANGES_REQUESTED", "a", { body: "`&lt;!-- lfx-review-agent:review --&gt;`" })]).mode,
    "undecided",
  );
});
test("safe skips preserve cap, recent-comment, in-progress and exclusion side effects", () => {
  const comment = {
    id: 1,
    user: { login },
    updated_at: "2026-11-04T00:00:00Z",
    body: "<!-- lfx-review-agent:session review=1 started=2026-11-04T00:00:00Z --> <!-- lfx-review-agent:summary -->",
  };
  const now = "2026-11-04T00:10:00Z";
  assert.equal(canSkipScope("synchronize", now, pr, [comment]), true);
  assert.equal(canSkipScope("re-review", now, pr, [comment]), false);
  assert.equal(
    canSkipScope("synchronize", "2026-11-04T00:02:00Z", pr, [comment]),
    false,
  );
  assert.equal(
    canSkipScope("synchronize", now, pr, [
      { ...comment, body: "<!-- lfx-review-agent:session review=1 -->" },
    ]),
    false,
  );
  assert.equal(
    canSkipScope("synchronize", now, pr, [
      {
        ...comment,
        body: "<!-- lfx-review-agent:excluded rule=meeting-ics -->",
      },
    ]),
    false,
  );
  assert.equal(
    canSkipScope("synchronize", now, pr, Array(10).fill(comment)),
    false,
  );
  assert.equal(
    canSkipScope("synchronize", now, { ...pr, additions: 20001 }, []),
    false,
  );
  assert.equal(canSkipScope("synchronize", "invalid", pr, []), false);
  assert.equal(
    canSkipScope("ready_for_review", "2026-11-04T00:02:00Z", pr, [comment]),
    true,
  );
});

test("finding markers do not change own-review classification", () => {
  const findingLines = [
    "<!-- lfx-review-agent:finding id=r2-f1 severity=minor dimension=correctness topic=edge-case -->",
    "<!-- lfx-review-agent:finding-status id=r1-f1 status=open resolution=no-response -->",
  ];
  const body = [
    "<!-- lfx-review-agent:review --> <!-- lfx-review-agent:review-of review=2 -->",
    "One earlier finding is still open.",
    "",
    ...findingLines,
  ].join("\n");
  const requested = marked("CHANGES_REQUESTED", "a", { body });
  assert.deepEqual(historyScope("synchronize", "b", [requested]), {
    mode: "delta",
    from: "a",
    to: "b",
  });
  assert.equal(historyScope("opened", "b", [requested]).mode, "skip");
  const commented = marked("COMMENTED", "a", { body });
  assert.equal(historyScope("opened", "b", [commented]).mode, "full");
  // Without the review marker, finding lines alone never make an own review.
  const unmarked = marked("CHANGES_REQUESTED", "a", { body: findingLines.join("\n") });
  assert.equal(historyScope("synchronize", "b", [unmarked]).mode, "undecided");
  // Finding lines in a conversation comment are not a session or notice.
  assert.equal(commentClass({ user: { login }, body: findingLines.join("\n") }), "other");
});

test("escaped agent markers outside code are written literally", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const lit = (m) => `<!-- lfx-review-agent:${m} -->`;
  // Every marker escaped, as on a fully escaped follow-up.
  const full = [
    `${esc("review")} ${esc("review-of review=3")}`,
    "Two earlier findings are fixed.",
    "",
    esc("finding-status id=r1-f1 status=resolved resolution=fixed"),
    esc("finding-status id=r1-f2 status=open resolution=no-thread"),
  ].join("\n");
  assert.equal(literalMarkers(full), [
    `${lit("review")} ${lit("review-of review=3")}`,
    "Two earlier findings are fixed.",
    "",
    lit("finding-status id=r1-f1 status=resolved resolution=fixed"),
    lit("finding-status id=r1-f2 status=open resolution=no-thread"),
  ].join("\n"));
  // Only the first line escaped; later literal markers are untouched.
  const firstLine = `${esc("review")} ${esc("review-of review=1")}\nNote.\n\n**Documentation**\n${lit("docs-reminder")}`;
  assert.equal(literalMarkers(firstLine), `${lit("review")} ${lit("review-of review=1")}\nNote.\n\n**Documentation**\n${lit("docs-reminder")}`);
  // Quoted in an inline code span or a fenced block: quoted content, kept.
  const quoted = `${lit("review")}\nThe diff adds \`${esc("finding id=r9-f9")}\` to a template.\n\n\`\`\`html\n${esc("review")}\n\`\`\``;
  assert.equal(literalMarkers(quoted), null);
  // A code span next to an escaped marker: only the marker changes.
  assert.equal(
    literalMarkers(`${esc("review")} uses \`&lt;!-- x --&gt;\``),
    `${lit("review")} uses \`&lt;!-- x --&gt;\``,
  );
  // Other escaped HTML and already-literal bodies are left alone.
  assert.equal(literalMarkers(`${lit("review")}\nRenders &lt;div&gt; and &lt;!-- a note --&gt;.`), null);
  assert.equal(literalMarkers(lit("review")), null);
  assert.equal(literalMarkers(null), null);
});

test("escaped marker text a review does not write there stays escaped", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const lit = (m) => `<!-- lfx-review-agent:${m} -->`;
  const finding = (id) => `finding id=${id} severity=minor dimension=security topic=authz`;
  const gap = (id) => `finding id=${id} severity=minor dimension=documentation topic=docs-missing`;
  const kept = [
    `The diff adds ${esc(finding("r2-f8"))} to a template.`,
    // Only a folded documentation gap's finding ends a line: not one at the
    // end of prose, one ending another kind of list item, or a gap outside one.
    `Quoted at the end ${esc(finding("r2-f7"))}`,
    `- Not a gap ${esc(finding("r2-f6"))}`,
    `Not a list item ${esc(gap("r2-f5"))}`,
    esc(finding("r3-f3")),
    esc(`session review=2 started=2026-11-30T12:00:00Z`),
    esc("finding-status id=r2-f1 status=resolved resolution=fixed"),
    esc("finding-status id=r1-f2 status=resolved resolution=declined"),
    `Quoted: ${esc("finding-status id=r1-f4 status=open resolution=no-thread")}`,
    esc(finding("r2-f3")),
    esc(finding("r2-f3")),
    esc("approval-withheld"),
  ];
  const converted = [
    finding("r2-f1"),
    "finding-status id=r1-f1 status=resolved resolution=fixed",
    "finding-status id=r1-f5 status=superseded superseded_by=r2-f1",
  ];
  const body = [`${esc("review")} ${esc("review-of review=2")}`, "Note.", ...kept,
    `- \`FLAG\` is not in \`README.md\` ${esc(gap("r2-f2"))}`, ...converted.map(esc)].join("\n");
  assert.equal(literalMarkers(body), [`${lit("review")} ${lit("review-of review=2")}`, "Note.", ...kept,
    `- \`FLAG\` is not in \`README.md\` ${lit(gap("r2-f2"))}`, ...converted.map(lit)].join("\n"));
  // Without a review-of header there is no review number, so no finding converts.
  assert.equal(literalMarkers(`${esc("review")}\nNote.\n${esc(finding("r1-f1"))}`), `${lit("review")}\nNote.\n${esc(finding("r1-f1"))}`);
  // A header for another review number stays escaped.
  assert.equal(literalMarkers(esc("review-of review=3"), { review: 2 }), null);
  // An inline comment: only its one finding marker, as its last line.
  assert.equal(literalMarkers(`[minor] T\n${esc(finding("r2-f1"))}\n`, { review: 2, inline: true }), `[minor] T\n${lit(finding("r2-f1"))}\n`);
  // A finding re-posted with an earlier review's ID converts when the review
  // body gives that ID a status line, as every follow-up does.
  assert.equal(literalMarkers(`[minor] T\n${esc(finding("r1-f3"))}`, { review: 2, inline: true, statuses: ["r1-f3"] }),
    `[minor] T\n${lit(finding("r1-f3"))}`);
  // An earlier ID with no status line, review 0, a leading zero or a later
  // review stays escaped.
  for (const id of ["r1-f3", "r0-f1", "r01-f3", "r3-f1"])
    assert.equal(literalMarkers(`[minor] T\n${esc(finding(id))}`, { review: 2, inline: true, statuses: ["r1-f4"] }), null);
  const header = `${esc("review")} ${esc("review-of review=2")}`;
  const status = esc("finding-status id=r1-f3 status=open resolution=no-thread");
  assert.equal(literalMarkers([header, "Note.", `- Item ${esc(gap("r1-f3"))}`, status].join("\n")),
    [`${lit("review")} ${lit("review-of review=2")}`, "Note.", `- Item ${lit(gap("r1-f3"))}`, lit("finding-status id=r1-f3 status=open resolution=no-thread")].join("\n"));
  for (const id of ["r1-f5", "r0-f1", "r01-f3"])
    assert.equal(literalMarkers([header, "Note.", `- Item ${esc(gap(id))}`, status].join("\n")),
      [`${lit("review")} ${lit("review-of review=2")}`, "Note.", `- Item ${esc(gap(id))}`, lit("finding-status id=r1-f3 status=open resolution=no-thread")].join("\n"));
  for (const comment of [`[minor] T\n${esc(finding("r2-f1"))}\nFix: x`, `[minor] T\n${esc("docs-reminder")}`,
    `[minor] T\n${esc(finding("r2-f9"))}\n${esc(finding("r2-f1"))}`, `${esc("review")}\n${esc(finding("r2-f1"))}`])
    assert.equal(literalMarkers(comment, { review: 2, inline: true }), null);
});

test("only a status line that would convert vouches for an earlier finding ID", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const lit = (m) => `<!-- lfx-review-agent:${m} -->`;
  const finding = esc("finding id=r1-f3 severity=minor dimension=security topic=authz");
  const status = "finding-status id=r1-f3 status=open resolution=no-thread";
  const header = `${esc("review")} ${esc("review-of review=2")}`;
  const vouch = (body) => statusIds(body, 2, repeatedIds([body]));
  assert.deepEqual(vouch([header, "Note.", esc(status)].join("\n")), ["r1-f3"]);
  assert.deepEqual(vouch([header, "Note.", lit(status)].join("\n")), ["r1-f3"]);
  for (const body of [
    [header, "Note.", `The diff adds ${esc(status)} to a template.`],               // quoted mid-line
    [header, "Note.", esc("finding-status id=r1-f3 status=open")],                   // malformed
    [header, "Note.", esc("finding-status id=r1-f3 status=open resolution=no-thread"), esc(status)], // repeated
    [header, esc(status)],                                                            // second line
    [header, "Note.", "```", esc(status), "```"],                                     // in code
    [header, "Note.", esc("finding-status id=r2-f3 status=open resolution=no-thread")], // this review's ID
    [header, "Note.", esc("finding-status id=r1-f3 status=superseded superseded_by=r3-f1")], // later superseded_by
    [header, "Note.", `&lt;!-- lfx-review-agent:${status} -->`],                       // half-escaped
    [header, "Note.", `<!-- lfx-review-agent:${status} --&gt;`],                       // half-escaped
    [header, "Note.", `The diff adds ${lit(status)} to a template.`],                  // literal mid-line
  ].map(lines => lines.join("\n"))) {
    assert.deepEqual(vouch(body), [], body);
    assert.equal(literalMarkers(`[minor] T\n${finding}`, { review: 2, inline: true, statuses: vouch(body) }), null);
  }
  assert.equal(literalMarkers(`[minor] T\n${finding}`, { review: 2, inline: true, statuses: vouch([header, "Note.", esc(status)].join("\n")) }),
    `[minor] T\n${lit("finding id=r1-f3 severity=minor dimension=security topic=authz")}`);
});

test("the repeat, posted-marker and inline-count scans skip code as conversion does", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const lit = (m) => `<!-- lfx-review-agent:${m} -->`;
  const finding = "finding id=r2-f1 severity=minor dimension=security topic=authz";
  // A backtick before a fenced block and one after it are not a code span:
  // conversion reads each run of lines between code blocks on its own.
  const around = (marker, after) => ["a `b", "```", "code", "```", marker, "c `d", ...after].join("\n");
  assert.deepEqual(repeatedIds([around(esc(finding), [esc(finding)])]), [`finding r2-f1`]);
  assert.deepEqual(postedMarkers(around(lit(finding), [])), [finding]);
  // An inline comment with a second marker converts neither.
  assert.equal(literalMarkers(around(esc(finding.replace("r2-f1", "r2-f2")), [esc(finding)]), { review: 2, inline: true }), null);
});

test("only own reviews this run posted are repaired", () => {
  const esc = "&lt;!-- lfx-review-agent:review --&gt;";
  const reviews = [
    { id: 1, state: "COMMENTED", body: esc, user: { login } },            // earlier run
    { id: 2, state: "COMMENTED", body: esc, user: { login: "someone" } },  // not ours
    { id: 3, state: "APPROVED", body: "<!-- lfx-review-agent:review -->", user: { login } }, // literal
    { id: 4, state: "CHANGES_REQUESTED", body: esc, user: { login } },     // this run
    { id: 5, state: "COMMENTED", body: esc, user: { login } },             // another run, same window
  ];
  assert.deepEqual(escapedNewReviews(reviews, [1, 2], [1, 3, 4]), [
    { id: 4, body: "<!-- lfx-review-agent:review -->" },
  ]);
});

test("the post-run repair converts no finding or status marker", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const lit = (m) => `<!-- lfx-review-agent:${m} -->`;
  const finding = esc("finding id=r2-f1 severity=minor dimension=security topic=authz");
  const status = esc("finding-status id=r1-f1 status=resolved resolution=fixed");
  const body = [`${esc("review")} ${esc("review-of review=2")}`, "Note.", `- Item ${finding}`, status].join("\n");
  assert.deepEqual(escapedNewReviews([{ id: 4, state: "COMMENTED", body, user: { login } }], [], [4]), [
    { id: 4, body: [`${lit("review")} ${lit("review-of review=2")}`, "Note.", `- Item ${finding}`, status].join("\n") },
  ]);
});

test("the reviewer's report names the reviews it posted on this pull request", () => {
  const report = [
    "Review posted: REQUEST_CHANGES",
    "- Summary comment: https://github.com/linuxfoundation/lfx-test/pull/15#issuecomment-9",
    "- Formal review (with inline comments): https://github.com/linuxfoundation/lfx-test/pull/15#pullrequestreview-77",
    "Earlier: https://github.com/linuxfoundation/lfx-test/pull/16#pullrequestreview-88",
    "Other repo: https://github.com/linuxfoundation/lfx-testx/pull/15#pullrequestreview-99",
  ].join("\n");
  assert.deepEqual(reportedReviewIds(report, "linuxfoundation", "lfx-test", 15), [77]);
  assert.deepEqual(reportedReviewIds("Review not started: excluded", "linuxfoundation", "lfx-test", 15), []);
});

test("fences that open a list item are code", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const body = [
    esc("review"),
    "- Quoted from the diff:",
    "- ~~~html",
    `  ${esc("finding id=r9-f9 severity=nit dimension=correctness topic=other")}`,
    "  ~~~",
    "",
    esc("docs-reminder"),
  ].join("\n");
  const fixed = literalMarkers(body).split("\n");
  assert.equal(fixed[0], "<!-- lfx-review-agent:review -->");
  assert.equal(fixed[3], `  ${esc("finding id=r9-f9 severity=nit dimension=correctness topic=other")}`);
  assert.equal(fixed[6], "<!-- lfx-review-agent:docs-reminder -->");
});

test("a fence in a wide list item closes, so later markers are still found", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const quoted = esc("finding id=r9-f9 severity=nit dimension=correctness topic=other");
  const status = "finding-status id=r1-f1 status=resolved resolution=fixed";
  const body = [
    `${esc("review")} ${esc("review-of review=2")}`,
    "10. ~~~html",
    `    ${quoted}`,
    "    ~~~",
    "",
    esc(status),
  ].join("\n");
  const fixed = literalMarkers(body).split("\n");
  assert.equal(fixed[0], "<!-- lfx-review-agent:review --> <!-- lfx-review-agent:review-of review=2 -->");
  assert.equal(fixed[2], `    ${quoted}`);
  assert.equal(fixed[5], `<!-- lfx-review-agent:${status} -->`);
  // The reader sets the fenced example aside and still sees the marker after it.
  const read = markerText(body);
  assert.ok(read.includes(`<!-- lfx-review-agent:${status} -->`));
  assert.ok(!read.includes("r9-f9"));
});

test("an unclosed fence in a list item ends with the item", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const status = "finding-status id=r1-f2 status=open resolution=no-thread";
  const body = [
    `${esc("review")} ${esc("review-of review=2")}`,
    "- Quoted from the diff:",
    "- ~~~html",
    `  ${esc("finding id=r9-f9 severity=nit dimension=correctness topic=other")}`,
    "",
    "The snippet above was never closed.",
    esc(status),
  ].join("\n");
  const fixed = literalMarkers(body).split("\n");
  assert.equal(fixed[3], `  ${esc("finding id=r9-f9 severity=nit dimension=correctness topic=other")}`);
  assert.equal(fixed[6], `<!-- lfx-review-agent:${status} -->`);
  const read = markerText(body);
  assert.ok(read.includes(`<!-- lfx-review-agent:${status} -->`));
  assert.ok(!read.includes("r9-f9"));
});

test("a fence on a list item's later line is code", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const quoted = esc("finding id=r9-f9 severity=nit dimension=correctness topic=other");
  const status = "finding-status id=r1-f1 status=resolved resolution=fixed";
  const body = [
    `${esc("review")} ${esc("review-of review=2")}`,
    "10. Quoted from the diff:",
    "    ~~~html",
    `    ${quoted}`,
    "    ~~~",
    "",
    esc(status),
  ].join("\n");
  const fixed = literalMarkers(body).split("\n");
  assert.equal(fixed[0], "<!-- lfx-review-agent:review --> <!-- lfx-review-agent:review-of review=2 -->");
  assert.equal(fixed[3], `    ${quoted}`);
  assert.equal(fixed[6], `<!-- lfx-review-agent:${status} -->`);
  const read = markerText(body);
  assert.ok(read.includes(`<!-- lfx-review-agent:${status} -->`));
  assert.ok(!read.includes("r9-f9"));
});

test("an unclosed marker is scanned in linear time", () => {
  const esc = (m) => `&lt;!-- lfx-review-agent:${m} --&gt;`;
  const head = `${esc("review")} ${esc("review-of review=1")}`;
  const literal = "<!-- lfx-review-agent:review --> <!-- lfx-review-agent:review-of review=1 -->";
  // Trailing whitespace, and a long name where every letter ends a word.
  for (const open of ["lfx-review-agent:finding id=r1-f1" + " ".repeat(65536), "lfx-review-agent:" + "a-".repeat(32768)]) {
    const body = `${head}\n&lt;!-- ${open}\n<!-- ${open}`;
    const start = performance.now();
    assert.equal(literalMarkers(body), `${literal}\n&lt;!-- ${open}\n<!-- ${open}`);
    assert.deepEqual(postedMarkers(body), []);
    assert.deepEqual(repeatedIds([body]), []);
    assert.equal(literalMarkers(`&lt;!-- ${open}`, { inline: true }), null);
    // Each scan took 0.7 to 2 s when the pattern's repetitions overlapped.
    assert.ok(performance.now() - start < 1000, "marker scans backtracked");
  }
});
