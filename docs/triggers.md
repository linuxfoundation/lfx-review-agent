# Triggers

Every webhook trigger targets the review controller, which calls the
Native reviewer (`linux-foundation~lfx-review-agent`). Only the sweep calls
the Native reviewer directly. Since 2026-11-14 every onboarded repository
runs through the controller; the triggers that called the Native reviewer
directly are deactivated, not deleted, and must stay off.
To move a repository between the two, see
[rollout and rollback](https://github.com/linuxfoundation/lfx-review-agent/blob/main/controller/README.md#pilot-replacement-and-rollback).

Webhook events reach the agent through the Guild GitHub App
(`guildai~github`), not through the `lfx-one` token. The app only delivers
events for repositories it can see, so before creating triggers:

- An organization owner installs the Guild GitHub App on the `linuxfoundation`
  organization and enables it for each repository.
- The workspace and the app installation must use the same GitHub
  connection. If a trigger never fires and no session appears, ask Guild
  which connection the trigger is bound to.
- The repository dropdown in the Guild trigger editor may not list the
  repository even when the app is installed. A trigger created with the CLI
  is not checked against that list, and it fires normally.

Each repository needs four webhook triggers, one per event the agent
handles. Each is scoped to one repository with `--service-config` and
leaves `agent_input` empty so the raw payload is forwarded. Trigger names
must be unique within the workspace.

| Event | Action | Trigger name | Starts |
| --- | --- | --- | --- |
| `pull_request` | `opened` | `lfx-review-agent <repo> opened controller` | the initial review |
| `pull_request` | `synchronize` | `lfx-review-agent <repo> synchronize controller` | a follow-up review after a push, or the initial review when a PR opened or last marked ready in the last 7 days never got one |
| `pull_request` | `ready_for_review` | `lfx-review-agent <repo> ready_for_review controller` | the review of a PR that was a draft |
| `issue_comment` | `created` | `lfx-review-agent <repo> re-review comment controller` | a review on a comment that starts with `@lfx-one re-review` (comment filter below) |
| time, hourly at minutes 2, 17, 32, 47 | | `lfx-review-agent sweep` (one per workspace) | the sweep (`scripts/sweep-trigger.sh`) |

`scripts/onboard-repo.sh` creates them. It takes one or more repository
names, checks them all before creating anything, and skips any trigger
that already exists for the controller, matched on repository, event,
action and agent, so it is safe to run again. It also skips an event that
still has an active trigger calling the Native reviewer directly, so no
event gets two reviews. It needs `jq`. lf-dbt's triggers end in
`controller pilot` instead; they predate the rollout.

```bash
WS=<workspace-id> scripts/onboard-repo.sh lfx-v2-example-service lfx-v2-other-service
guild trigger list --workspace <workspace-id> --limit 200
```

To list the onboarded repositories, run `scripts/onboarded-repos.sh`. It
prints one repository per line and changes nothing. A repository counts as
onboarded when it has an active `synchronize` trigger for the Native
reviewer, the controller or `REVIEW_AGENT`. The sweep builds its `repos` list
with the same rule: both scripts source `scripts/lib/triggers.sh`.

```bash
WS=<workspace-id> scripts/onboarded-repos.sh
```

Without the `ready_for_review` trigger, a PR opened as a draft gets no
review, and commits pushed
while a PR is a draft are never reviewed, so an earlier approval stays in
place.

When the agent starts handling another event, add it to `TRIGGERS` in
`scripts/onboard-repo.sh` and to the table above, then rerun the script
for every onboarded repository. It creates only the missing trigger.

The sweep is one time trigger for the whole workspace. Its input is
`{"lfx_review_agent_event": "sweep", "repos": [...]}`, and
`scripts/sweep-trigger.sh` builds `repos` from the active `synchronize`
triggers, so the list never goes into this repository. Without `--apply` it only
prints what it would do. It updates the existing trigger in place, setting
`repos` and the schedule and keeping its active or inactive state, or creates it
when there is none (a new trigger starts active). When no `synchronize` trigger
is left, it deactivates the sweep instead. Guild has no trigger delete; use
`guild trigger deactivate <id>` to stop the sweep. When a repository leaves the
review, rerun the script and delete the `lfx-review-agent-pending` label in that
repository. The sweep removes the label from pull requests outside its list, but
only while the token can still reach them.

```bash
WS=<workspace-id> scripts/sweep-trigger.sh            # dry run
WS=<workspace-id> scripts/sweep-trigger.sh --apply
guild trigger activate <sweep-trigger-id>
```

Create triggers only for repositories the `lfx-one` token covers. A trigger
on any other repository fails its first GitHub read, and the session stops
with a configuration fault before anything is posted.

## Re-review comment filter

Without a filter, the `issue_comment` trigger fires on every comment,
including issue comments and the agent's own, and each one starts a full
model run that Step 0 then ends. On 2026-10-28 that was 1,369 runs across
the onboarded repositories, almost none of them re-review requests, so
the triggers were deactivated on 2026-10-29.

Guild's GitHub triggers now check the comment text before starting a
session. Two `service_config` keys control it: `required_text`, and
`required_text_regex`, which makes `required_text` an RE2 pattern
searched anywhere in the comment body, ignoring case. Every re-review
trigger uses:

```json
{"repo": "linuxfoundation/<repo>", "required_text": "^\\s*@lfx-one\\s+re-review\\b", "required_text_regex": true}
```

The `^` anchor means the comment must start with the phrase, after any
leading whitespace. A phrase later in the comment, a quote reply
(`> @lfx-one re-review`), and `re-reviewed` do not start a session. Step 0
in `PROMPT.md` applies the same starts-with check. In the Guild trigger
editor, these keys are **Require text in comment** and **Use regex**.

`scripts/onboard-repo.sh` creates the trigger with the filter.
`scripts/re-review-trigger.sh` adds it to existing triggers that lack it,
reads the saved filter back, and only then activates the trigger, for
every repository that still has an active `synchronize` trigger. Without
`--apply` it only prints what it would do.

```bash
WS=<workspace-id> scripts/re-review-trigger.sh            # dry run
WS=<workspace-id> scripts/re-review-trigger.sh --apply
```

`guild trigger update --service-config` replaces the whole config, so a
manual update must include `repo` as well as the filter keys.
