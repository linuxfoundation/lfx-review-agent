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
