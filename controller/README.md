# Review controller

The root remains the Native reviewer. Publish it as 0.1.38 before
deploying the controller, which calls that Native version.
Install the controller, reviewer and operations agent in the same workspace
with `REVIEWER_LOGIN` configured.
The reviewer's Guild model policy selects the model. The operations agent
makes no model calls.
If a GitHub read fails or returns an unexpected shape, the controller fails
open: it passes the original input to the reviewer, which applies every gate
itself, and reports `Fallback: controller read failed (...)`.

## Publishing

Publish the operations agent first. It handles the start notice, final PR
checks, review submission and recap update. Stage it with the controller's
pinned dependencies and register it as a private TypeScript agent.

```bash
(
set -e
ops=$(bash ./controller/stage-operations.sh)
trap 'rm -rf -- "$ops"' EXIT
(cd "$ops" && npm ci && npm run build)
guild agent save linux-foundation~lfx-review-operations --path "$ops" \
  --create-if-missing --agent-type GUILD_TYPESCRIPT --no-bump --publish \
  --version-number 0.1.3 -m "Review operations"
)
```

Install the operations agent in the review workspace and grant it the existing
GitHub credential as described in [Agent grants](../README.md#agent-grants).
Set `CRED`, `WS` and `OPS_AGENT_ID` to the credential, workspace and operations
agent UUIDs. Grant the eight operations before publishing the Native reviewer.

```bash
guild credentials policy create "$CRED" \
  --decision ALLOW \
  --operations pulls_get,pulls_list_reviews,pulls_create_review,issues_list_comments,issues_create_comment,issues_update_comment,issues_add_labels,issues_remove_label \
  --workspaces "$WS" \
  --agents "$OPS_AGENT_ID"
```

On a fresh install, only this agent needs `pulls_create_review`. During a
migration, the previous Native reviewer also needs that permission for rollback,
including on a replacement credential. See [Credential policy](../README.md#credential-policy).

Publish the Native reviewer from the repository root. The controller has no
`guild.json`, so name the agent, and pass
`--no-bump`: for a TypeScript agent, `guild agent save` otherwise bumps the
version in `package.json` before it uploads.

```bash
cd controller
npm ci
npm test
guild agent save linux-foundation~lfx-review-controller --no-bump --publish --version-number <package.json version> -m "Call reviewer <reviewer version> (PR #<n>)"
```

Guild builds the controller in a clean directory with `tsc --build`.
`npm test` runs the same build with `--force`. Without it, the incremental
build reuses `dist/tsconfig.tsbuildinfo` from earlier builds and can report
no errors for code that Guild's clean build rejects: controller 0.1.10
first failed that way on a type error that local tests had passed.

Run `npm ci` first. Guild installs exactly what `package-lock.json` pins,
but `git pull` does not update `node_modules`. When the lockfile moved,
for example to a new integration version, a local build against the old
packages fails or passes differently from Guild's: controller 0.1.11
failed locally against the still-installed integration 1.0.8 until
`npm ci` installed 1.0.9.

A version whose build fails stays a draft without a version number, so
fix the code and publish again with the same number. After publishing,
check that the webhook triggers use the new version: `guild trigger list`
shows it as `workspace_agent.agent_version.version_number`.

## Escaped marker repair

The reviewer sometimes posts its formal review with HTML-escaped markers
(`&lt;!-- lfx-review-agent:review --&gt;`). They show as text on GitHub,
and metrics readers miss them; later runs still read them. After the
reviewer returns, the controller takes the review links in its Step 7
report (`.../pull/<n>#pullrequestreview-<id>`), lists the PR's reviews
again, and repairs each own review that the report links and that was not
in the list read before the reviewer ran. It rewrites escaped
`lfx-review-agent:` markers outside Markdown code to the literal form and
updates the review with `pulls_update_review` (integration 1.0.8). Escaped
text in code, fenced blocks in list items included, is quoted content and
stays.

- Only reviews this run posted are changed. Earlier reviews, reviews
  another run posted meanwhile, other accounts' reviews and inline
  comments are never touched. A report that links no review makes no
  extra read.
- A failed list or update is reported in the result and never fails the
  run; the review is already posted.
- Runs the controller does not prepare are not repaired: the sweep
  calls the Native reviewer directly, and a controller read failure falls
  back to the reviewer without a review list.
- Updating a review sends a `pull_request_review` `edited` webhook. No
  trigger subscribes to it, so the repair starts no run.

## Draft recovery

A push to a pull request that never got a review starts its first review
when the pull request was opened within the last 7 days (`PROMPT.md` Step
3). A draft opened earlier and marked ready while its `ready_for_review`
webhook was lost would miss that window, so for a push to a never-reviewed
pull request opened more than 7 days ago, the controller reads its issue
events (`issues_list_events`, integration 1.0.9) and takes the newest
`ready_for_review` time. If that time is inside the window, the push gets
the first review, and the reviewer receives the time as
`prepared.ready_for_review_at`. Otherwise, or when the read fails, the
controller skips without a model call: the reviewer has no tool to read
events, so it could not decide differently.

- Only that case reads events. A pull request's full event list can run to
  hundreds of KB, so the controller keeps only `ready_for_review` events
  and passes on one timestamp.
- A draft marked ready with no later push still gets no automatic review:
  GitHub search can't filter on when a pull request was marked ready, so
  the sweep can't find it. A `@lfx-one re-review` comment starts one.

The controller needs one more operation on the credential:

```bash
guild credentials policy create "$CRED" \
  --decision ALLOW \
  --operations issues_list_events \
  --workspaces <workspace-uuid> \
  --agents <controller-agent-uuid>
```

## Review material pre-fetch

After every skip, cooldown, running and debounce gate passes on an open,
non-draft pull request within the size limits, the controller reads four
more GitHub endpoints in parallel: `pulls_list_files`, `pulls_list_commits`,
`pulls_list_review_comments` and `repos_compare_commits` (for the merge
base). Each response is narrowed with Zod schemas to strip avatar, URL,
`diff_hunk` and `node_id` bloat, paginated up to 10 pages and bounded at
200 KB per field before being passed to the reviewer in `prepared`.

- Every pre-fetched read is fail-open: if an individual call fails, is not
  yet granted on the controller's credential policy, exceeds the page or
  byte cap, or returns an unexpected shape, the controller omits only that
  key and the reviewer reads GitHub itself.
- Author verification (Step 5a.1), live CI checks (Step 5a.2) and the final
  HEAD/base recheck (Step 5c) are never pre-fetched.

Grant the four read operations on the controller's existing `lfx-one-github`
credential:

```bash
guild credentials policy create "$CRED" \
  --decision ALLOW \
  --operations pulls_list_files,pulls_list_commits,pulls_list_review_comments,repos_compare_commits \
  --workspaces <workspace-uuid> \
  --agents <controller-agent-uuid>
```

## Test before replacing triggers

Use a separate checkout and three new private agent names. Stage and publish
the test operations agent first. In the test reviewer's `guild.yaml`, point
the sub-agent at that version. Replace its tool name in `PROMPT.md` with
`agent_<owner>_<test-operations-name>`. Publish the test reviewer, then
point the test controller's `calls` reference at that reviewer version.

Install all three in a test workspace. Grant the operations agent the eight
GitHub operations under Publishing. Bind a GitHub credential restricted to
the disposable repository. Set `REVIEWER_LOGIN` and
`REVIEW_AGENT_HELP_URL` and choose the reviewer's model through Guild
policy. For a sandbox outside Linux Foundation, scope the controller,
reviewer and operations agent to that specific sandbox owner and repo
before staging. Use the test integration's SDK and owner in both TypeScript
agents and its name in the test reviewer's manifest.

The SDK is private: sign in to Guild with an account that can read
`linux-foundation~lfx-one-github`. From `controller/`, run `npm ci` and
`npm test`. Use `guild agent test` with captured webhook inputs first.
Check closed PR, active review, cooldown, reviewed HEAD,
initial review and follow-up cases, including publication and approval rules.
Then create only test-repository webhook triggers targeting the test controller
and check real GitHub delivery. Deactivate those triggers when finished.

## Pilot replacement and rollback

Since 2026-11-14 every onboarded repository's webhook triggers target the
controller: lf-dbt's are named `<old name> controller pilot`, the rest
`<old name> controller`. `scripts/onboard-repo.sh` creates controller
triggers for a new repository. Use the steps below to move a repository
between the controller and the Native reviewer.

`trigger update` cannot change agents; names are workspace-unique. Creation
starts webhooks active; there is no inactive-create flag. Qualify full input
handling before cutover.

1. Pilot one repository. Save `guild --mode json trigger get "$OLD_ID"` for
   each original, recording IDs/names, active states, integration/credential,
   repo/event/action, full `service_config` and `agent_input`. Leave inactive
   originals untouched with no replacement. Avoid onboarding/filter helpers.
2. Verify the same GitHub connection/credential for the controller first.
   Creation chooses credentials for caller/workspace/agent; no CLI binding
   override exists. Also authorize the controller UUID on that credential:
   create an ALLOW policy scoped to the pilot workspace and controller, for
   `pulls_get`, `pulls_list_reviews`, `issues_list_comments`,
   `issues_add_labels`, `issues_create_comment`, `issues_update_comment`,
   `pulls_update_review`, `issues_list_events`, `pulls_list_files`,
   `pulls_list_commits`, `pulls_list_review_comments`,
   `repos_compare_commits`.
   Keep the Native policy and default-deny for unmatched operations. The
   workspace uses only credentials scoped to it, so also grant the
   credential to the controller (root README, Agent grants). See the
   root README's Credential policy commands. Verify access before cutover.
3. Deactivate all active originals: `guild trigger deactivate "$OLD_ID"`.
   Verify with `trigger get`; retain originals and let running reviews finish.
4. Copy each snapshot into the flags below. Choose an unused `NEW_NAME`
   (old name plus `controller pilot`); record each old/new ID pair.

   ```bash
   guild --mode json trigger create --workspace "$WS" --type webhook \
     --agent linux-foundation~lfx-review-controller --name "$NEW_NAME" \
     --integration "$INTEGRATION" --event "$EVENT" --action "$ACTION" \
     --service-config "$CONFIG" "${INPUT_FLAGS[@]}"
   ```

   Preserve repo and `required_text`/regex in `CONFIG`. For null input use
   `INPUT_FLAGS=()`; otherwise `INPUT_FLAGS=(--input "$INPUT_JSON")` with the
   full JSON/placeholders. Compare saved replacements; deactivate on mismatch.
5. This is not atomic: record the gap and inspect deliveries/sessions for
   missed events. Never reactivate originals while replacements are active.
6. Run `WS="$WS" scripts/sweep-trigger.sh --apply`. The Native sweep always
   includes both agent groups and retains its existing activation state.
7. Rollback: deactivate/verify every replacement, then
   `guild trigger activate "$OLD_ID"` only for originally active IDs. Repeat 6.
