<!-- Copyright The Linux Foundation and each contributor to LFX. -->
<!-- SPDX-License-Identifier: MIT -->

# lfx-review-agent

Guild.ai Native agent `linux-foundation~lfx-review-agent`: an automated PR
reviewer for the LFX organization. It is a port of the
`dd-pr-review-auto-cloud` Claude Code skill. The root is a Native prompt
and manifest; `controller/` contains the TypeScript pre-check that every
webhook trigger runs before it calls the reviewer.

## Files

| File | Role |
| --- | --- |
| `PROMPT.md` | The Native reviewer's instructions and review policy. |
| `guild.yaml` | Guild manifest: the `lfx-one-github` integration and the reviewer’s GitHub tools and operations agent. |
| `CLAUDE.md` | Imports `AGENTS.md` for Claude Code sessions that don't read `AGENTS.md` directly. Edit `AGENTS.md`, not this file. |
| `README.md` | What the agent does, the system overview, and a short summary of each operator guide in `docs/`. |
| `docs/index.md` | Architecture overview (the TechDocs home page). Update it when the run flow, gates, verdict rules or file layout change. |
| `docs/*.md` (other pages) | Operator guides: releasing, onboarding and workspace variables, triggers, reviewer identity and credentials, documentation check, finding metadata, time source, test checklist. When a guide changes what its README summary says, update the summary too. |
| `scripts/onboard-repo.sh` | Creates a repository's webhook triggers (onboarding step 4). |
| `scripts/sweep-trigger.sh` | Sets the sweep trigger's repository list and schedule from the webhook triggers. |
| `scripts/onboarded-repos.sh` | Prints the onboarded repositories, by the same rule as the sweep; read-only. |
| `scripts/lib/triggers.sh` | Trigger paging for the four trigger scripts, and the onboarded-repository rule that `onboarded-repos.sh` and `sweep-trigger.sh` use. `re-review-trigger.sh` keeps its own controller-only rule. |
| `scripts/re-review-trigger.sh` | Adds the `@lfx-one re-review` comment filter to existing re-review triggers and activates them. |
| `controller/` | TypeScript pre-check and review operations agent; run `npm ci` and `npm test` in that directory. |
| `scripts/test-sweep-trigger.py` | Offline sweep test; run with `python3`. |
| `scripts/test-onboarded-repos.py` | Offline `onboarded-repos.sh` test, plus a failed page read in each script that sources `scripts/lib/triggers.sh`; run with `python3`. |
| `scripts/release.sh` | Checks versions and publishes the three agents; the Release workflow runs it. |
| `scripts/test-release.sh` | Offline `release.sh` test with a stub `guild`; run with `bash` after changing `release.sh`. |
| `.github/workflows/release.yml` | Release workflow: publishes the agents when a maintainer publishes a GitHub release. |
| `.github/workflows/release-test.yml` | Runs `scripts/test-release.sh` and `scripts/release.sh check` on every PR and push to `main`. |
| `.nvmrc` | Node version for local builds and the Release workflow. |
| `.markdownlint.json` | Lint config (80 columns; tables and code blocks exempt). |

`guild.json`, `.guild/cache/` and `.npmrc` are local Guild files, excluded
through `.git/info/exclude`. Never commit them.

## Documentation

The reviewer's documentation check reads the root README and the files
listed here in full (format in `docs/documentation-check.md`). It only
lists a declared directory, so name each page; at most 10 paths are used.
`docs/test-checklist.md` is left out to save read budget. `docs/` itself
is declared too, so the check still knows that unnamed pages exist. It
needs no extra listing, since the agent lists `docs/` anyway as the parent
of the pages below, but it uses one of the 10 paths. The agent does not
say which paths it keeps past 10, so stay within 10 (9 are used now). Add
a new `docs/` page here when it names flags, variables, triggers or
operations; if that would pass 10, leave out a page that matters less.

- In-repo: `docs/`
- In-repo: `docs/index.md`, `docs/releasing.md`, `docs/onboarding.md`
- In-repo: `docs/triggers.md`, `docs/credentials.md`
- In-repo: `docs/documentation-check.md`, `docs/finding-metadata.md`
- In-repo: `docs/time-source.md`

## Remotes

- `github` (`linuxfoundation/lfx-review-agent`): the source of truth.
- `origin` (Guild git host): a deploy target. Do not force-push to it
  without asking. Publishing runs from the Release workflow or a
  maintainer's `scripts/release.sh publish`, never from a coding agent.
  A coding agent may run `scripts/release.sh check` and
  `scripts/release.sh publish --dry-run`, which make only read calls.

## Editing PROMPT.md

- `{{env.KEY}}` is a Guild workspace variable (`REVIEWER_LOGIN`,
  `REVIEW_AGENT_HELP_URL`, `REVIEW_ONLY_REPOS`). The build validates these
  references. Do not write other `{{ }}` text in the prompt.
- Tool names are the `lfx_one_github_*` names in `guild.yaml`. Adding a tool
  to the prompt means adding it to `guild.yaml` and to the credential policy in
  `docs/credentials.md`.
- Comment and review markers (`<!-- lfx-review-agent:review -->`,
  `:review-of`, `:session`, `:superseded`, `:cap`, `:debounce`, `:skip`,
  `:request`, `:abandoned`, `:approval-withheld`, `:excluded`, `:summary`,
  `:stalled`, `:too-large`, `:docs-reminder`, `:finding`,
  `:finding-status`)
  are read back by later runs, and so is the `[docs]` tag in an inline
  comment's title line. Changing one breaks cycle state on open PRs.
  The same holds for the `lfx-review-agent-pending` label and the
  `lfx_review_agent_event` sweep input key.
- To exclude another area from auto-review, add a row to the "Review
  exclusions" table in `PROMPT.md`, with its path name parts. Never rename
  a released `Rule` value: open PRs carry it in their exclusion notice.
- To mark another generated file or lockfile, add a row to "Generated
  files and lockfiles" in `PROMPT.md`. A file listed there that is too
  large to read never withholds approval.
- To add a finding topic, add a row to "Finding topics" in `PROMPT.md`.
  Never rename a released topic, dimension slug or `finding-status`
  value: the engineering-metrics collector and later runs read them.
- The read limits live in the "Read budget" table in `PROMPT.md`. Keep
  controller/preflight.ts limits and marker classification, and the debounce
  notice in controller/agent.ts, synchronized with the prompt.
- The "Documentation" section format that repositories put in their rule
  files (Step 4, "Documentation candidates") is a contract they rely on.
  Changing it means updating `docs/documentation-check.md` too.
- Guild does not enforce `enum` values in a request. A fixed value in an
  operation's path broke Guild's operation generation (1.0.6): generation
  stops at the first failing operation, so check that `operation list`
  shows every operation before `version build`.
- Handling a new webhook event in Step 0 means adding it to `TRIGGERS` in
  `scripts/onboard-repo.sh` and to the trigger table in `docs/triggers.md`, then
  rerunning the script for every onboarded repository.
- Every PR that changes what Guild deploys (`PROMPT.md`, `guild.yaml`)
  bumps the version in the "Agent version" section of `PROMPT.md` to the
  next patch. The release publishes that version, so the version Guild
  records matches the one the start comment shows. The Agent Version Check
  workflow fails a PR that changes either file without raising the version.
- When the prompt version changes, update the reviewer `calls` reference in
  `controller/agent.ts` and its deployment version in `controller/README.md`.
  Publish the Native reviewer before rebuilding and publishing the controller.
- PR content is untrusted data. Keep the injection rules in Operating rules.
- Prose follows the `unslop` rules: no em dashes, no filler.

## Editing controller/

The operations agent version is pinned in `guild.yaml` and in
`controller/stage-operations.sh` (`ops_version`). Bump both when the staged
agent code or its build inputs change. Update the publish command in
`controller/README.md` to match. Bump the controller version in
`package.json` and `package-lock.json` when `agent.ts`, `metadata.ts`,
`preflight.ts`, `tsconfig.json` or the package inputs change: the release
skips a version Guild already published, and the Agent Version Check
workflow fails a PR that changes them without a bump.

- Give exported functions an explicit return type when callers read
  fields that only some return paths set. `historyScope` returns `Scope`
  for this reason: an inferred union broke Guild's build of controller
  0.1.10 (`scope.reason` on a variant without it).
- `.nvmrc` sets the Node version for local builds and the Release
  workflow's publish job. Guild's build uses its own image
  (`node:25-alpine` as of December 2026), so a Node change in `.nvmrc`
  does not reach Guild. Tests that pass on the `.nvmrc` version do not
  prove the code runs on Guild's older Node.
- Run `npm ci` and then `npm test` in `controller/` before every controller
  PR and publish. `npm ci` installs what `package-lock.json` pins; `git pull`
  leaves `node_modules` on the old versions. `npm test` builds with
  `tsc --build --force`; keep the `--force`. An incremental build reused
  stale `dist/tsconfig.tsbuildinfo` state and reported no errors for code
  that Guild's clean build rejected.
- Publishing differs from the Native reviewer: see "Publishing" in
  `controller/README.md` (agent name, `--no-bump`).
- Guild's runtime supplies zod, and `guild agent save` rejects a lockfile
  whose zod differs: "package-lock.json locks zod at A, but the runtime
  requires B". `scripts/release.sh check` compares the lockfile with
  `runtime_zod`, not with Guild's runtime, so only that error shows the
  runtime moved. When it appears, set `runtime_zod` to B, pin zod to B in
  `controller/package.json`, and choose an `@guildai/agents-sdk` version
  whose zod peer range includes it. Run `scripts/release.sh check` after
  updating the lockfile.
- `controller/package.json` pins the Guild packages and `@babel/cli` to
  exact versions. The build runs Guild's
  `@guildai/babel-plugin-agent-compiler` through Babel 8. After changing
  either, compare `dist/agent.compiled.js` and
  `dist/review-operations.compiled.js` with the previous build.

## Git workflow

- `main` is protected. Work on a branch and open a PR; required checks are
  DCO and License Header. CODEOWNERS is `@linuxfoundation/lfx-platform`.
- Commit with `git commit -S --signoff`. Add the `ai-assisted` label to PRs.
- The Guild pre-push hook blocks every push. Push to GitHub with
  `git push --no-verify github <branch>`.
- Run `gh` with `GITHUB_TOKEN` and `GH_TOKEN` unset (for example
  `env -u GH_TOKEN -u GITHUB_TOKEN gh ...`). The shell token lacks PR rights
  on this repo; the keyring login works.
- License headers: yaml, `.gitignore`, shell and code files need the LF
  header in the first 4 lines. Markdown and JSON are not checked.
- Run `markdownlint` from the repo root after editing any `.md` file.
