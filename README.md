# linux-foundation~lfx-review-agent

An automated pull request reviewer for LFX repositories, built as a
[Guild.ai](https://guild.ai) Native agent. It reviews pull requests as the
`lfx-one` GitHub account, through a custom Guild integration (see [Reviewer
identity](docs/credentials.md#reviewer-identity)).
`PROMPT.md` is the system prompt; `guild.yaml` is the Guild manifest.

## Purpose

LFX teams open many pull requests across many repositories, and every one
needs a first pass for the same classes of problems. This agent does that
first pass automatically, so human reviewers start from a reviewed change
instead of a blank diff. It assists other reviewers and does not replace
them.

What it does on each review:

- Reads the diff and the commit messages, and reviews them in one pass for
  correctness, security, performance, test coverage, documentation, and the
  data privacy, data subject rights, and data residency concerns that apply
  to LFX services.
- Checks the change against the repository's own rule files (`CLAUDE.md`,
  `AGENTS.md`, `CONTRIBUTING.md`, `.claude/rules/`), read from the target
  branch so a PR can't change the rules it is judged by. It reviews each
  repository within the architecture it already uses.
- Posts one formal review with inline comments on the changed lines. Each
  finding is labeled `[blocking]`, `[minor]`, `[nit]`, or `[question]`.
- Posts a conversation comment with a short Summary of the change, a
  Decision (approved, approved with minor comments, or needs changes) with
  a tally of the findings, and the full recap in a collapsed Details block.
- Flags in-repo docs that a PR leaves missing or contradicts, names the
  gaps at the top of the summary, and reminds the author about docs
  outside the repository that it can't read (see
  [Documentation check](docs/documentation-check.md)).
- Follows up on later pushes by reviewing only the new commits, and
  reconciles what other reviewers and bots have already said.
- Approves only PRs authored by org members. For anyone else it still
  reviews, but withholds approval until a maintainer approves.

It is built to run unattended. Pull request content is treated as data, so
text in a diff or comment that tries to steer the verdict is reported as a
security finding instead of followed. Prompts that a repository ships as
its product are reviewed as code. It also limits itself: a cap on review
rounds per PR, a debounce on rapid pushes, and a check that skips drafts and
closed PRs.

Some areas always need a human reviewer. The "Review exclusions" table in
`PROMPT.md` lists them; today it has one rule, meeting calendar (ICS)
downloads. When a PR touches a listed area, the agent posts a note saying
why it won't review the PR and skips every later push on it. If it had
approved an earlier commit, it replaces that approval with a "changes
requested" review so the PR can't merge without a human. To ask for a fresh
check, a maintainer deletes that note and then pushes a commit, or
converts the PR to a draft and marks it ready again (needed when the agent
never reviewed a PR opened and last marked ready more than 7 days ago,
since a push then starts nothing). The agent reviews the PR only if it no
longer changes an excluded area.

## System overview

```mermaid
flowchart LR
    pr["GitHub pull request<br/>opened, pushed, or marked ready<br/>+ re-review comment"]
    app["Guild GitHub App"]
    trigger["Guild webhook trigger"]
    sweep["Guild time trigger<br/>four sweeps an hour"]
    controller["lfx-review-controller<br/>preflight, eligibility & history"]
    agent["lfx-review-agent<br/>Native model reviewer<br/>verdict + inline findings"]
    github["GitHub API<br/>via lfx-one GitHub integration"]
    operations["lfx-review-operations<br/>guarded review submission"]

    pr -->|PR / comment webhook| app
    app --> trigger
    sweep -->|sweep input| agent
    trigger -->|event payload| controller
    controller -->|read PR, reviews & comments<br/>pending labels, debounce notices & marker repair| github
    github -->|PR data| controller
    controller -->|prepared context or fallback input| agent
    agent -->|read diff, commits, rules & checks<br/>notices, reactions & labels| github
    github -->|PR data| agent
    agent -->|claim, check, submit & finish<br/>verdict, inline feedback & recap| operations
    operations -->|submit formal verdict with inline comments,<br/>start notice, recap & labels| github
    github -->|approval, comment review or requested changes,<br/>inline findings and summary feedback| pr
```

The [architecture overview](docs/index.md) explains how the parts fit
together.

## When it runs

It runs from GitHub webhook events delivered by Guild: `pull_request`
(`opened`, `synchronize`, `ready_for_review`) and `issue_comment`
(`created`, a PR comment that starts with `@lfx-one re-review`). A Guild
comment filter on the `issue_comment` trigger drops every other comment
before a session starts; see [Triggers](docs/triggers.md). Each webhook
trigger starts the review controller (`linux-foundation~lfx-review-controller`,
in `controller/`). It skips a closed, merged or draft PR, a running
review, the five-minute cooldown, an already reviewed head, or a push to a
never-reviewed PR opened and last marked ready more than 7 days ago without
a model call.
Otherwise it calls this agent and repairs escaped markers in the review it
posted.

A Guild time trigger also starts a sweep four times an hour, at minutes 2, 17,
32 and 47. Each sweep reviews at most one PR that is owed a review: a push
dropped because a review was running or the agent had just commented, a review
that did not finish, or a PR opened in the last 7 days that never got one. One
PR per run keeps each review in its own session: a run that grows past the
model's context limit ends without posting anything, and it would take every
review in the run with it. The agent marks PRs that may be owed a review with
the label `lfx-review-agent-pending` and removes it when a review finishes on
the current head. Removing it by hand only takes that PR out of the sweep. Never
rename it: open PRs carry it.

## Repository

GitHub (`linuxfoundation/lfx-review-agent`) is the source of truth and the
backup of the Guild setup. Guild's own git host is a deploy target:
`guild agent save` pushes there. Keep both remotes on the same history.

```bash
git remote add github git@github.com:linuxfoundation/lfx-review-agent.git
```

Changes go through a pull request on GitHub. Each PR that changes
`PROMPT.md` or `guild.yaml` bumps the version in the "Agent version" section
of `PROMPT.md`, which the start comment shows. A PR that changes the staged
operations agent bumps its version, and a PR that changes the controller
bumps `controller/package.json`. The Agent Version Check workflow fails the
PR otherwise.

`guild.json` (the Guild agent ID) stays untracked, as Guild's
`.git/info/exclude` sets up; the agent is `linux-foundation~lfx-review-agent`.

## Releasing

A maintainer publishes a GitHub release with a tag on `main`. The Release
workflow then publishes the operations agent, the Native reviewer and the
controller, in that order. The publish job waits for a maintainer's
approval in the `production` environment and reads its Guild API key from
AWS Secrets Manager. [Releasing](docs/releasing.md) covers the checks, the
API key and AWS role, and the local dry run.

## Onboarding a repository

Set the three workspace variables (`REVIEWER_LOGIN`,
`REVIEW_AGENT_HELP_URL`, `REVIEW_ONLY_REPOS`) before publishing the agent
or enabling triggers. Each new repository then needs, in order: the Guild
GitHub App enabled for it, the repository added to the `lfx-one` token,
`lfx-one` in a team that CODEOWNERS or branch protection accepts, and its
triggers. [Onboarding](docs/onboarding.md) has the variable values and
the steps.

## Triggers

Each onboarded repository has four webhook triggers that start the review
controller: `opened`, `synchronize`, `ready_for_review`, and a re-review
comment trigger with a Guild comment filter. One time trigger per
workspace runs the sweep. `scripts/onboard-repo.sh`,
`scripts/sweep-trigger.sh` and `scripts/re-review-trigger.sh` create and
update them, and `scripts/onboarded-repos.sh` lists the onboarded
repositories. [Triggers](docs/triggers.md) has the trigger table, the
scripts and the comment filter.

## Reviewer identity and credentials

The agent posts as the `lfx-one` GitHub account through the custom
`linux-foundation~lfx-one-github` integration, which uses a fine-grained
token owned by `lfx-one`. Workspace-scoped credential policies limit the
GitHub operations each of the three agents may call, and each agent needs
a grant of the credential in the review workspace.
[Reviewer identity and credentials](docs/credentials.md) covers the token
permissions, the policy commands, the grants and replacing the token.

## Author organization gate

Step 5a.1 approves only when the PR's `author_association` is `MEMBER` or
`OWNER`. A member whose org membership is private can show as
`CONTRIBUTOR`. That fails safe: the review still runs, but approval is
withheld until a maintainer approves. Making membership public fixes it.

## Review-only repositories

A repository listed in the `REVIEW_ONLY_REPOS` workspace variable gets the
full review, inline comments and follow-ups, but never an approval. A review
that would approve is posted as a comment marked approval-withheld, with the
decision "Review passed, human approval required" and a note that the
repository is set to review only. A review with blocking findings still
requests changes. The list lives in the workspace, not in this repository,
so private repository names stay private; changing it needs no new agent
version.

To add a repository, append it to the variable before creating its
triggers. Otherwise its first reviews can approve. Adding an onboarded
repository leaves the agent's earlier approvals in place, since a later
comment review does not replace them; dismiss those by hand.

While `lfx-one` has write access to the repository, its "changes
requested" reviews block merging under branch protection, as on other
repositories. Since the agent never approves here, a later passing review
can't clear one; that review adds a note asking a maintainer to dismiss
the earlier one after checking the fixes. With the triage role instead,
the agent can still review, comment and label, but none of its reviews
count toward branch protection.

## Documentation check

The Documentation dimension flags docs that a PR leaves missing or
contradicts as `[minor][docs]` findings, and reminds the author about docs
outside the repository that the agent can't read. A repository can declare
where its docs live in a "Documentation" section of its rule files.
[Documentation check](docs/documentation-check.md) describes the check and
the section format.

## Finding metadata

Each finding and each follow-up outcome carries a hidden marker that the
engineering-metrics Review Agent page reads. See
[Finding metadata](docs/finding-metadata.md) for what the markers record.

## Time source

A Native agent has no clock. The prompt takes "now" from the webhook
timestamp, or for a sweep from the session start line that Guild writes.
[Time source](docs/time-source.md) has the details and a fallback.

## Test checklist

Run the [test checklist](docs/test-checklist.md) on a throwaway PR before
enabling triggers on a real repository.

## Ideas

- **Scheduled sweep.** Stall detection and Slack notification of an
  unresolved cycle need a schedule trigger and are not handled yet.

## History

This agent is a port of the `dd-pr-review-auto-cloud` Claude Code routine.
Behavior carried over from that routine was checked against real review
history:

- Bot `COMMENTED` and `DISMISSED` reviews interleave with real verdicts
  (`linuxfoundation/lfx-v2-campaign-service` PR #99), so Step 2 excludes them
  from the terminal set.
- An `APPROVED` review can become `DISMISSED` after later pushes
  (`linuxfoundation/lfx-self-serve` PR #2979), so Step 3 treats a dismissed
  review as evidence that a first review ran.

## License

Copyright The Linux Foundation and each contributor to LFX.

This project's source code is licensed under the MIT License. A copy of the
license is available in LICENSE.

This project's documentation is licensed under the Creative Commons
Attribution 4.0 International License (CC-BY-4.0). A copy of the license is
available in LICENSE-docs.
