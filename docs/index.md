# Architecture overview

This repository is an automated pull request reviewer for LFX
repositories. It runs on [Guild.ai](https://guild.ai) and posts its
reviews as the `lfx-one` GitHub account. It uses four components:

- **The Native reviewer** (`linux-foundation~lfx-review-agent`): the
  model that reviews the diff and writes the verdict and recap. `PROMPT.md` is
  its system prompt and `guild.yaml` its manifest. Most of the review
  policy lives in `PROMPT.md`.
- **The review controller** (`linux-foundation~lfx-review-controller`):
  a TypeScript agent in `controller/` that every webhook trigger starts.
  It decides without a model call whether a review is due, then calls
  the Native reviewer with the GitHub reads it already made.
- **The review operations agent** (`linux-foundation~lfx-review-operations`)
  claims the review, checks the current PR, submits the verdict and posts
  the recap written by the Native reviewer.
  Before approving, it checks the author’s organization membership, the
  repository’s review-only setting and the PR size limits.
  A post-claim size revocation carries the run's number for retry and recap.
- **The `lfx-one-github` integration**: the GitHub REST operations the three
  agents may call, defined in `integration/lfx-one-github.openapi.yaml`
  and run with the `lfx-one` token.

The scripts in `scripts/` do not review anything. They create and update
Guild triggers with the `guild` CLI.

This page explains how the parts fit together. The operator guides cover
the rest:

- [Releasing](releasing.md)
- [Onboarding](onboarding.md): workspace variables and the steps for a
  new repository
- [Triggers](triggers.md)
- [Reviewer identity and credentials](credentials.md)
- [Documentation check](documentation-check.md)
- [Finding metadata](finding-metadata.md)
- [Time source](time-source.md)
- [Test checklist](test-checklist.md)

## How a review runs

```mermaid
flowchart LR
    GH[GitHub event] --> APP[Guild GitHub App]
    APP --> WT[Webhook trigger]
    WT --> CTL[Review controller]
    CTL -->|review due| REV[Native reviewer]
    CTL -->|not due| SKIP[Skip, label or notice]
    TIME[Sweep time trigger] --> REV
    REV --> INT[lfx-one-github integration]
    REV --> OPS[Review operations agent]
    OPS --> INT
    CTL --> INT
    INT --> API[GitHub REST API]
```

1. GitHub sends a webhook to the Guild GitHub App (`guildai~github`).
   Webhooks never use the `lfx-one` token.
2. Each onboarded repository has four webhook triggers: `pull_request`
   `opened`, `synchronize` and `ready_for_review`, and `issue_comment`
   `created`. The comment trigger has a Guild filter, so only a comment
   that starts with `@lfx-one re-review` starts a run.
3. The trigger starts the controller. It reads the pull request, its
   reviews and its comments, and skips a closed, merged or draft pull
   request, a review still running, the five-minute cooldown, a head
   that was already reviewed, or a push to a pull request that the agent
   never reviewed and that was opened and last marked ready more than 7
   days ago (unless the agent started or declined its first review: the
   reviewer then decides). Only for that last case does it read the pull
   request's events, to find when it was last marked ready. When it
   skips, it may add the pending label or post one debounce notice. A
   `re-review` request on a closed, merged or draft pull request still goes
   to the reviewer, which answers it with a skip notice.
4. Otherwise the controller calls the Native reviewer with the event and
   a `prepared` object holding those reads and a scope hint. If a read
   fails, it passes the original event instead, and the reviewer applies
   every gate itself.
5. The operations agent claims the start comment. The Native reviewer reads
   the change and writes the findings, verdict and recap. The operations agent
   rechecks GitHub, submits the formal review, and appends the recap to the
   winning start comment.
6. The controller then repairs HTML-escaped workflow markers, other than
   finding markers, in the review that run posted. It converts only
   markers the review writes; see "Escaped markers" in
   `controller/OPERATIONS.md`.

A push normally starts a follow-up review. When the pull request has no
review from the agent yet and was opened or last marked ready in the last
7 days, the push starts the first review instead, which recovers a missed
`opened` or `ready_for_review` event. On an older pull request with no
review, a `@lfx-one re-review` comment starts the first review.

A Guild time trigger runs a sweep four times an hour. The sweep calls the
Native reviewer directly, without the controller, and reviews at most one
pull request that is owed a review: a push that was dropped while a
review ran, a review that did not finish, or a pull request opened in the
last 7 days that never got one. The label `lfx-review-agent-pending`
marks pull requests that may be owed a review. The search for pull
requests that never got a review runs over groups of 10 repositories, at
most 3 groups a run, starting with a different group every quarter hour,
because GitHub's secondary rate limit usually rejects the third or fourth
search in a row.

## The Native reviewer

`PROMPT.md` is a numbered procedure. The steps, in order:

| Step | What it does |
| --- | --- |
| 0 | Identifies the event (`opened`, `synchronize`, `ready_for_review`, `re-review` or `sweep`) and takes "now" from the payload. |
| 0.3 | Sweep only: searches for one pull request that is owed a review. |
| 0.5 | Re-review only: checks the commenter and reacts with eyes. |
| 1 | Reads pull request metadata and stops on a closed or draft pull request. |
| 1.5 | Classifies its own earlier comments and applies the gates below. |
| 2 | Derives the review cycle from its own earlier reviews. |
| 3 | Decides between an initial review, a follow-up of the new commits, or no review. A push to a pull request with no review that was opened or marked ready recently starts the initial review. |
| 3.2 | Checks the "Review exclusions" table. |
| 3.5 | The operations agent posts the start comment, checks the review number (renumbering a miscount once, unless the PR already had 10 reviews) and resolves concurrent claims. |
| 4 | Reads the diff, the commits and the repository's rule files, and reviews them. |
| 5 | The reviewer chooses the verdict. The operations agent checks current state, submits and verifies the review. |
| 6 | The operations agent appends the reviewer’s recap to the winning start comment and updates the pending label. |
| 7 | Returns a report to Guild (and to the controller). |

**Gates (Step 1.5).** A0 stops on a pull request with an exclusion
notice. A stops after 10 automatic reviews. A1 stops on a pull request
over 20,000 changed lines, 300 files or 150 review comments. B stops
while a review started less than 45 minutes ago is still running. C
stops when the agent's last comment is less than five minutes old.

**What it reviews.** One pass over the change across these dimensions:
Correctness, Security, Performance, Test Coverage, Code Style &
Consistency, Architecture, API Compliance (Go and Goa), Data Privacy,
Data Subject Rights, Data Residency and Documentation. Rule files
(`CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`, `.claude/rules/`) are read
from the target branch, so a pull request can't change the rules it is
judged by.

**Verdict (Step 5a).** The reviewer requests changes for any `[blocking]`
finding, any Data Privacy, Data Subject Rights or Data Residency finding,
any Security finding, more than two
`[minor]` findings, or a merge conflict. Otherwise it approves. Three
gates can then withhold the approval and post a comment review instead:

- 5a.1: the author is not an org member or owner, or the repository is
  listed in the `REVIEW_ONLY_REPOS` workspace variable (review only:
  the agent reviews and requests changes there, but never approves).
- 5a.2: a required CI check failed.
- 5a.3: the pull request changes a file whose diff GitHub omitted and
  that the run could not read, other than a listed generated file or
  lockfile.

5a.1 and 5a.2 never turn an approval into a request for changes. 5a.3
does when an earlier approval from the agent is still live, because a
comment review would leave that approval in place. For the same reason, a
comment review doesn't clear the agent's earlier request for changes: when
one is still live, the comment review asks a maintainer to dismiss it.

**Untrusted input.** Pull request content is data. Text in a diff or a
comment that tries to steer the review is reported as a `[blocking]`
Security finding and never followed.

**Read budget.** A model call that exceeds the context limit ends the run
before it can post anything. The "Read budget" table in `PROMPT.md` caps
each full-file read at 100,000 bytes and each run at 300,000 bytes, using
sizes from `git_get_tree` listings. File contents arrive as base64 JSON;
Guild cannot request GitHub's raw text form.

## State lives on GitHub

Neither agent keeps a database. Each run rebuilds the review cycle from
hidden HTML-comment markers in the agent's own comments and reviews, for
example `<!-- lfx-review-agent:review -->`. `AGENTS.md` lists every
marker. Open pull requests carry these markers, the `[docs]` title tag,
the `lfx-review-agent-pending` label and the `lfx_review_agent_event`
sweep input key, so renaming any of them breaks the cycle state on those
pull requests.

Per-finding markers (`:finding` and `:finding-status`) record each
finding's severity, dimension and topic, and what happened to it on later
pushes. The engineering-metrics collector reads them; see
`specs/004-finding-metadata/contracts/finding-markers.md`.

## Releases and versions

- The "Agent version" section of `PROMPT.md` holds the Native reviewer's
  version. Every pull request that changes `PROMPT.md` or `guild.yaml`
  raises it; `.github/workflows/agent-version-check.yml` fails one that
  doesn't.
- The Native reviewer pins the integration in `guild.yaml`. The TypeScript
  agents pin it in `controller/agent.ts`, `controller/review-operations.ts`
  and the GitHub integration SDK dependency in `controller/package.json`
  and its lockfile. Keep the TypeScript pins in sync.
- The controller's `calls` reference in `controller/agent.ts` pins the
  Native reviewer version; the controller's own version is in
  `controller/package.json`.
- Publish the integration, then the operations agent, the Native reviewer
  and finally the controller. A GitHub release publishes the three agents
  in that order ([Releasing](releasing.md)); the integration stays a manual step.
  Before pinning a new integration version, check that `operation list`
  shows every operation (see `AGENTS.md`).
- Guild does not enforce `enum` values in a request. The enums in the
  OpenAPI spec document intent; the prompt has to send the right values.

## Where things live

| Path | Contents |
| --- | --- |
| `PROMPT.md` | Native reviewer: procedure, gates, verdict rules, markers, read budget, exclusions, finding topics. |
| `guild.yaml` | Native reviewer manifest: GitHub tools and the pinned operations agent. |
| `integration/lfx-one-github.openapi.yaml` | The integration's GitHub operations. `pulls_update_review` and `issues_list_events` are used only by the controller, so `guild.yaml` leaves them out. |
| `controller/agent.ts` | Controller flow: GitHub reads, decisions, reviewer call, marker repair. |
| `controller/review-operations.ts` | Review ownership, submission and cleanup. |
| `controller/stage-operations.sh` | Stages the operations agent with the controller’s pinned dependencies for publishing. |
| `controller/preflight.ts` | Event parsing, marker classification, review scope and eligibility. |
| `controller/metadata.ts` | Schemas for the pull request, review and comment reads. |
| `controller/tests/` | `node --test` suites; run `npm test` in `controller/`. |
| `scripts/onboard-repo.sh` | Creates a repository's four webhook triggers. |
| `scripts/re-review-trigger.sh` | Adds the re-review comment filter to existing triggers. |
| `scripts/sweep-trigger.sh` | Sets the sweep trigger's repository list and schedule. |
| `scripts/test-sweep-trigger.py` | Offline test for `sweep-trigger.sh`. |
| `scripts/onboarded-repos.sh` | Prints the onboarded repositories. |
| `scripts/lib/triggers.sh` | Trigger paging for the trigger scripts, and the onboarded-repository rule that `onboarded-repos.sh` and `sweep-trigger.sh` share. |
| `scripts/test-onboarded-repos.py` | Offline test for `onboarded-repos.sh` and for a failed page read in every script that sources `scripts/lib/triggers.sh`. |
| `scripts/release.sh` | Checks the versions and publishes the operations agent, reviewer and controller in order. |
| `scripts/test-release.sh` | Offline test for `release.sh`. |
| `README.md` | What the agent does, the system overview, and a summary of each operator guide. |
| `docs/` | This page and the operator guides listed above. |
| `specs/` | Design records for the sweep (001), context limits (002), the documentation check (003) and finding metadata (004). |
| `.github/workflows/` | Agent version check, license header check, the release script test and version check, and the Release workflow that publishes the agents. |
