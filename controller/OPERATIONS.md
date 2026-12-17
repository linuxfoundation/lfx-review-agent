# LFX review operations

The Native LFX reviewer calls this TypeScript agent to claim a review notice,
check the pull request, submit or correct a formal review, revoke an approval,
and finish the notice with the reviewer’s recap. It uses the workspace’s
`REVIEWER_LOGIN` and `REVIEW_ONLY_REPOS` and the `lfx-one-github` integration.
The agent makes no model calls.

## Projected list results

When a tool result is over about 73,000 characters, Guild returns a GitHub
list as `{"_meta": {"projected": true, "totalItems": N, ...}, "items": [...]}`
instead of an array. Guild does not enforce the response schema, so every list
read goes through `listItems` in `metadata.ts`. It returns `items` and fails
closed when `items` holds fewer or more than `totalItems` entries: the claim
and the final checks are decided from these lists, so a partial list is a
failed read. `totalItems` counts the one page the tool returned, so
pagination is unchanged.

`listItems` checks the item count only. Only one projected list, a comment
list, has been inspected field by field. Its projection dropped `reactions`
and the API URL fields such as `url` and `issue_url`, and kept `html_url` and
every comment body whole. Whether any earlier projected list was a review
list is unknown. `_meta` gives no way to detect a truncated body. `finish`
rewrites the start notice from the body it read, so a truncated notice body
would be written back.

## Claim numbering

After `claim` posts the start notice, it rereads the PR's comments to settle
ownership, and checks `review_number` against the reviewer's own comments
posted before the notice. The next number is one more than the highest
`review=N` in their `session` or `abandoned` markers, read the way Step 1.5
reads them: anywhere outside Markdown code, escaped or not.

A start notice updated within gate B's 45-minute hang limit is a running
review. When an earlier numbered comment was created at or after `started`,
or a summary was updated then, another run claimed or finished after the
gates ran. A comment without `created_at` is dated by its `updated_at`.
Gate C stops most runs whose gates saw such a comment. A run that skips
gate C, such as `ready_for_review` or one after an `abandoned`, `stalled`
or `too-large` comment, may have seen it and still be superseded; the
pending label brings the sweep back to review it.

- The next number: the claim goes on to the ownership check, unless a
  review is running or another run claimed or finished after the gates, in
  which case the claim is superseded. A hung run that finishes after the
  gates changes the history without a running start, so the number alone
  does not show that the gates saw it.
- The highest number while every comment that carries it is a start notice
  and one of them is running: a concurrent run read the same history, and
  the claim is superseded. A start notice past the hang limit does not count
  as a concurrent run.
- Any other number: when another run claimed or finished after the gates,
  the claim is superseded. When a review is running, the claim is
  superseded. Otherwise the reviewer's gates saw that history and it
  miscounted, so the tool returns `renumber` with the next number and the
  reviewer claims once more.

A miscount may hide the gate A cap of 10 auto-reviews as well, so before
returning `renumber` the tool counts attempts the way Step 1.5 does. It
reads the PR's reviews, counts the own comments with a session marker, and
leaves out start notices past the hang limit that have no published review.
At 10 or more it rewrites its notice as `superseded`, saying the pull
request reached the limit, removes the pending label as a sweep's gate A
stop does, and returns `capped`. It adds no label, so the sweep does not
come back to the PR every hour. If the review list cannot be read, the tool
withdraws the notice with the pending label and returns the error.

On every result except `owner` and `capped`, the tool adds the pending label
first and then rewrites its notice as `superseded`, which later runs do not
count. The label means a sweep comes back if no run ends up owning the review,
for example when two runs each withdraw because of the other. When the winning
run finishes after the label goes on, it removes the label; otherwise one sweep
finds no review due and removes it. The tool retries a 5xx rewrite failure
once, then returns the error. A later sweep closes out a notice left live only
when its number has no published review. A notice that reuses the number of a
finished review stays a stale start: the PR shows a start notice for that
number that never gets a summary, and the run fails with the rewrite error.
Replace the notice's whole body by hand, as the tool would have:
`<!-- lfx-review-agent:superseded review=N -->` on the first line, then one
line saying the notice had the wrong review number.

The check runs on the read after posting, so a failed read keeps its
existing handling: the pending label, and the abandoned and stalled limits
that bound retries.

## Escaped markers

The model sometimes writes a marker as `&lt;!-- ... --&gt;`. `submit` and
`correct` write escaped agent markers literally in the review body and in
each inline comment body, so later runs and the metrics collector can read
`finding` markers. Escaped text inside Markdown code stays as it is.

The metrics collector reads only literal markers, so converting quoted PR
text would let a PR author plant findings or statuses under the
reviewer's name. An escaped marker outside code converts only when this
review writes it there (`preflight.ts`, `ownMarker`):

- Review body, first line: `review`, `review-of` with this review's
  number, `too-large` and `excluded`. Second line: `approval-withheld`.
- Review body, later lines: `docs-reminder`, `finding-status` and
  `finding` on a line of their own, and a folded documentation gap's
  `finding` at the end of a list item. A folded gap's marker is always
  `severity=minor dimension=documentation topic=docs-missing`, so a
  `finding` with other values at the end of prose stays escaped.
- Inline comment: one `finding` marker, as the last line, and no other
  marker in the comment.
- A `finding` ID is `r<N>-f<k>` for this review's `N`, or an earlier
  review's ID that the review body gives a `finding-status` line. Only a
  status line that would convert by the rules here counts, escaped or not:
  a quoted fragment or a malformed status does not. A follow-up writes a
  status line for every earlier ID, so this accepts an item re-posted with
  its earlier ID. The tool does not check that the
  earlier ID was ever posted: it has no list of earlier inline comments.
  A `finding-status` ID belongs to an earlier review, and `superseded_by`
  to this review or an earlier one. `N` and `k` have no leading zero.
  Severity, dimension, status, resolution and reason are values from the
  finding-markers contract; a topic is checked by shape.
- An ID written more than once in the review, escaped or not, converts
  nowhere. The repeat check sets Markdown code aside exactly as
  conversion does, so a code span can't hide one copy from it.

Any other escaped marker text stays escaped. A planted marker that passes
every check still converts: a valid `r<N>-f<k>` line for this review
quoted as the last line of an inline comment or on a line of its own in
the body, a folded gap marker for this review quoted at the end of a list
item, or an earlier ID quoted together with a matching status line in the
body. For that case the prompt has the reviewer quote marker text in a
code span, without its `<!--` and `-->`.

`correct` sends no inline comments, so it cannot tell an ID that the
original review's inline comments repeat either. It converts a `finding` or
`finding-status` marker only when the posted review it corrects already
carries the same marker literally, that is, when `submit` converted it.
A marker that stayed escaped at `submit` stays escaped in the correction.

The controller's post-run repair (`controller/README.md`, "Escaped marker
repair") uses the same checks on the review body, but converts no `finding`
or `finding-status` marker: it sees only the body, so it cannot tell an ID
that an inline comment repeats. `submit` has already converted those.
