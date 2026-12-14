# Onboarding

## Workspace variables

The prompt reads three workspace variables. Guild only checks at build time
that the references are well formed, so set all three before publishing the
agent and before enabling triggers. Set one with `guild workspace variable
set KEY=VALUE --workspace <workspace-id>`.

| Variable | Value |
| --- | --- |
| `REVIEWER_LOGIN` | The GitHub login the credential posts as: `lfx-one`. |
| `REVIEW_AGENT_HELP_URL` | `https://github.com/linuxfoundation/lfx-review-agent/issues`. Used in the cap notice, the start comment, and the summary footer. |
| `REVIEW_ONLY_REPOS` | Comma-separated `owner/repo` entries the agent reviews but never approves, or `none`. A bare repository name means `linuxfoundation/<name>`. See [Review-only repositories](https://github.com/linuxfoundation/lfx-review-agent/blob/main/README.md#review-only-repositories). |

If `REVIEWER_LOGIN` does not match the account that posts, the agent stops
after its first comment and reports a configuration fault (Step 3.5,
identity check). Until the variable is fixed, each new
event posts another stray session-start comment, because the own-comment
filter cannot see the earlier ones.

## Onboarding a repository

Do these in order. Steps 1 to 3 need an organization owner or the
repository's admins. Step 4 starts live reviews on the repository's next
PR event, so do it last.

1. **Guild GitHub App.** An organization owner enables the Guild GitHub App
   (`guildai~github`) for the repository, so webhook events reach Guild.
   See [Triggers](triggers.md).
2. **`lfx-one` token.** Add the repository to the existing `lfx-one`
   fine-grained token. Edit the token; do not regenerate it, or the Guild
   credential and its policies stop working. An organization owner must
   approve the change. See
   [Reviewer identity](credentials.md#reviewer-identity).
3. **CODEOWNERS.** Add `lfx-one` to the team the repository's CODEOWNERS
   or branch protection accepts, with write access. Without it, the
   agent's approvals are advisory. For a repository that should get
   reviews but no approvals, also add it to `REVIEW_ONLY_REPOS`, and still
   give `lfx-one` write or triage access (see
   [Review-only repositories](https://github.com/linuxfoundation/lfx-review-agent/blob/main/README.md#review-only-repositories)).
4. **Triggers.** Run `scripts/onboard-repo.sh` for the repository, then
   `scripts/sweep-trigger.sh --apply` so the sweep covers it. The
   sweep searches for PRs that never got a review in groups of 10
   repositories, at most 3 groups a run. The group it searches first moves
   to the next group every quarter hour, so each group goes first in turn,
   however many repositories there are (`PROMPT.md` Step 0.3). See
   [Triggers](triggers.md).

No agent, prompt, or credential policy change is needed. The review
exclusions in `PROMPT.md` apply to every repository; add a rule there first
if the new repository has code the agent must not review.
