# LFX review operations

The Native LFX reviewer calls this TypeScript agent to claim a review notice,
check the pull request, submit or correct a formal review, revoke an approval,
and finish the notice with the reviewer’s recap. It uses the workspace’s
`REVIEWER_LOGIN` and `REVIEW_ONLY_REPOS` and the `lfx-one-github` integration.
The agent makes no model calls.
