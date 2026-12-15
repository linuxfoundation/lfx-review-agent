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

Before `claim` posts the start notice, it reads the PR's comments and checks
`review_number`. The next number is one more than the highest `review=N` in
the reviewer's own `session` and `abandoned` markers, escaped or not. A claim
may also reuse the highest number while every comment that carries it is
still a start notice: a concurrent run read the same history, and the
ownership check after posting supersedes the later notice. Any other number
fails, and nothing is posted. A number that is too high is a miscount, since
history only adds numbers: the error gives the next number, and the reviewer
retries once with it. A lower number can mean another run claimed or
finished after this run's gates, so the error tells the reviewer to stop.

When the read itself fails, `claim` adds the pending label so the sweep
retries, as it does when the read after posting fails. A projected list
missing items fails the same way on every run, so it gets no label and the
PR waits for its next push. This read is separate
from the ownership reread, because a notice with a wrong number would
otherwise be on the PR before the check, where later runs count from it.

## Escaped markers

The model sometimes writes a marker as `&lt;!-- ... --&gt;`. `submit` and
`correct` write escaped agent markers literally in the review body and in
each inline comment body, so later runs and the metrics collector can read
`finding` markers. Escaped text inside Markdown code stays as it is.
