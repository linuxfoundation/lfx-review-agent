# Reviewer identity and credentials

How the agents reach GitHub as `lfx-one`, and which GitHub operations each
one may call.

## Reviewer identity

Reviews and comments post as the `lfx-one` GitHub account (a regular user
account, shown as "LFX One [bot]"). Guild's shared `guildai~github`
integration connects as the Guild GitHub App instead, so the review agents
use a custom integration, `linux-foundation~lfx-one-github`.

- The integration wraps 23 GitHub REST operations: the 20 in `guild.yaml`,
  `pulls_create_review` for the operations agent, and two controller-only
  operations (see `controller/README.md`):
  `pulls_update_review` for escaped marker repair, and `issues_list_events`
  (from 1.0.9) to find when a pull request was marked ready for review.
  The OpenAPI spec is
  `integration/lfx-one-github.openapi.yaml`. The spec declares an HTTP
  bearer security scheme. In Guild the connection uses the
  API Key auth type with the header `Authorization: Bearer {token}`.
- The credential is a fine-grained personal access token owned by
  `lfx-one`, with resource owner `linuxfoundation`. Grant it read and write
  on Pull requests and Issues, read on Contents and Commit statuses, and
  access to each repository the agent reviews. Without Commit statuses,
  the CI check reads fail and the agent reviews as before, without the CI
  check gate. Fine-grained tokens have no Checks permission, so check runs
  can't be read on private and internal repositories; there the gate uses
  commit statuses only, and says nothing about check runs. An
  organization owner must approve it. Connect it from your shell and
  never commit it: `guild integration connect
  linux-foundation~lfx-one-github --owner linux-foundation`.
- Set `REVIEWER_LOGIN` to `lfx-one`. The re-review phrase is
  `@lfx-one re-review`.
- An `APPROVE` from `lfx-one` counts toward required reviews only if the
  account is in a team that branch protection or CODEOWNERS accepts.
  Otherwise it is advisory.

To use the Guild App bot instead, point `guild.yaml` back at
`guildai~github` and set `REVIEWER_LOGIN` to the App's bot login
(`<app-slug>[bot]`).

## Credential policy

**Fresh install.** A new credential starts with an allow-all policy.
Create separate workspace-scoped policies for the Native reviewer, controller
and operations agent before removing allow-all. The command below grants the
Native reviewer the operations in `guild.yaml`. Only the operations agent needs
`pulls_create_review` on a fresh install.
With allow-all gone, merge, push, and delete operations are refused by
default. Operation names are the bare names below, without the
`lfx_one_github_` tool prefix. Add explicit `DENY` policies only after
checking the names against the integration, since a misspelled name matches
nothing.

```bash
CRED=<credential-id>   # guild credentials list --owner linux-foundation

guild credentials policy create "$CRED" \
  --decision ALLOW \
  --operations pulls_get,pulls_list_files,pulls_list_commits,pulls_list_reviews,pulls_list_review_comments,issues_list_comments,issues_create_comment,issues_update_comment,issues_create_reaction,repos_compare_commits,repos_get_content,git_get_tree,users_get_by_username,repos_get_branch,repos_get_branch_rules,checks_list_for_ref,repos_get_combined_status,search_issues,issues_add_labels,issues_remove_label \
  --workspaces <workspace-uuid> \
  --agents <native-reviewer-uuid>
```

**Migration.** Add the operations agent's policy and workspace credential
grant before switching reviewers. Keep the existing Native reviewer's
`pulls_create_review` permission while rollback to that version is supported.
After the rollback window, use the fresh-install Native policy above.

There is no command to update a policy. To allow a new operation on an
existing credential, create another `ALLOW` policy with only the new
operations, for example the CI check reads added in 0.1.15, the sweep
operations added in 0.1.18, and the tree read added in 0.1.21:

```bash
guild credentials policy create "$CRED" \
  --decision ALLOW \
  --operations repos_get_branch,repos_get_branch_rules,checks_list_for_ref,repos_get_combined_status \
  --workspaces <workspace-uuid> \
  --agents <agent-uuid>

guild credentials policy create "$CRED" \
  --decision ALLOW \
  --operations search_issues,issues_add_labels,issues_remove_label \
  --workspaces <workspace-uuid> \
  --agents <agent-uuid>

guild credentials policy create "$CRED" \
  --decision ALLOW \
  --operations git_get_tree \
  --workspaces <workspace-uuid> \
  --agents <agent-uuid>
```

Guild does not enforce `enum` values in a request: an enum in the
integration spec documents the intended value only. `issues_add_labels`,
`issues_remove_label` and `issues_create_reaction` rely on the prompt to
send the intended value. Putting the label name in the remove operation's
path broke Guild's operation generation (1.0.6), so 1.0.7 keeps the
`{name}` parameter.

`--workspaces` takes a UUID or `<owner>~<name>`, not a bare workspace name.
The controller's operations are listed under
[Pilot replacement and rollback](https://github.com/linuxfoundation/lfx-review-agent/blob/main/controller/README.md#pilot-replacement-and-rollback).
On the same credential, set `WS` to the workspace UUID and `OPS_AGENT_ID` to
the operations agent UUID, then grant its eight GitHub operations:

```bash
guild credentials policy create "$CRED" \
  --decision ALLOW \
  --operations pulls_get,pulls_list_reviews,pulls_create_review,issues_list_comments,issues_create_comment,issues_update_comment,issues_add_labels,issues_remove_label \
  --workspaces "$WS" \
  --agents "$OPS_AGENT_ID"
```

After checking all three agents' scoped policies, remove the new credential's
allow-all policy:

```bash
guild credentials policy list "$CRED"
guild credentials policy delete <allow-all-policy-id>
```

If the credential is deleted and reconnected, its policies are gone and this
step must be repeated for the new credential ID. A session that cannot
resolve the credential stops at its first call with `401 Unauthorized:
Integration credentials not configured for lfx-one-github`.

### Agent grants

The workspace has **Use only credentials scoped to this workspace** turned
on (workspace Credentials page), so agents there cannot use the
organization's shared credentials. The org-owned `lfx-one-github`
credential reaches the agents only through a grant: on that page, under
**Bind a credential to an agent in this workspace**, choose **Grant** for
each of `lfx-review-agent`, `lfx-review-controller` and
`lfx-review-operations`, and grant
`linux-foundation~lfx-one-github` under **Granted to this agent**. Do not use
**Dedicated to this agent**: it creates a new credential without the
policies above.

Runs use grants made by the user they run as, so make the grants from the
maintainer's account. Deleting the credential deletes its grants. Without
them, every run stops at its first GitHub call with `401 Unauthorized:
Integration credentials for linux-foundation~lfx-one-github are not
available in this workspace`. `guild integration version test --account`
does not check grants, so it passes either way; check a real session after
any credential change.

### Replacing the token

The fine-grained token expires; its settings page shows the date. Replace
it before then. GitHub shows a new value only once and disables the old
one immediately, so the new value must reach Guild right away. The CLI cannot
change the token on an existing credential, so a replacement is:

1. Delete the old credential (`guild credentials delete <id>`), after
   recording its policies with `guild credentials policy list <id>`.
2. Connect the new token with `guild integration connect
   linux-foundation~lfx-one-github --owner linux-foundation`. Leave out
   `--token` so the token is read from a hidden prompt.
3. Restore the recorded agent- and workspace-scoped policies on the new
   credential ID. During the rollback window this includes
   `pulls_create_review` for both the previous Native reviewer and the
   operations agent. Verify the policies, then delete the new allow-all policy.
4. Grant the new credential to all three agents ([Agent grants](#agent-grants)).
5. Check that the next session reads GitHub.
