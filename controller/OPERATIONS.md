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

- The next number: the claim goes on to the ownership check.
- The highest number while every comment that carries it is a start notice:
  a concurrent run read the same history, and the claim is superseded.
- Any other number: the tool marks its notice `superseded`, which later runs
  do not count. When an earlier numbered comment was created at or after
  `started`, another run claimed or finished after the gates ran, and the
  claim is superseded. When a start notice was updated within gate B's
  45-minute hang limit, a review is running, and the claim is superseded.
  Otherwise the reviewer's gates saw that history and it miscounted, so the
  tool returns `renumber` with the next number and the reviewer claims once
  more. The tool retries a 5xx rewrite failure once. If the rewrite still
  fails, it adds the pending label before it returns the error. A later
  sweep closes out the notice only when its number has no published
  review. A notice that reuses the number of a finished review stays a
  stale start: the PR shows a start notice for that number that never gets
  a summary, and the run fails with the rewrite error. Replace the
  notice's whole body by hand, as the tool would have:
  `<!-- lfx-review-agent:superseded review=N -->` on the first line, then
  one line saying the notice had the wrong review number.

The check runs on the read after posting, so a failed read keeps its
existing handling: the pending label, and the abandoned and stalled limits
that bound retries.

## Escaped markers

The model sometimes writes a marker as `&lt;!-- ... --&gt;`. `submit` and
`correct` write escaped agent markers literally in the review body and in
each inline comment body, so later runs and the metrics collector can read
`finding` markers. Escaped text inside Markdown code stays as it is.
