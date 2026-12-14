# Releasing

A maintainer publishes a GitHub release with a tag on `main`. The Release
workflow (`.github/workflows/release.yml`) then publishes the three agents
in order: the operations agent, the Native reviewer, then the controller.
The review workspace installs auto-update, so publishing is the deploy.
GitHub runs the workflow file from the tagged commit, so a tag on a commit
from before the workflow was added starts nothing.

1. The check job checks out the commit the tag named when the release was
   published, stops unless that commit is on `main`, and runs
   `scripts/release.sh check`: the `guild.yaml` operations pin equals
   `ops_version`, the controller's `calls` reference equals the `PROMPT.md`
   version, and the controller lockfile has its own version and the zod
   that Guild's runtime requires. It also stops unless the `production`
   environment exists with required reviewers and deployments from release
   tags only: GitHub would create a missing environment with no rules.
2. The publish job runs in the `production` environment, after a
   maintainer approves it, and runs `scripts/release.sh publish`:
   - It skips each agent whose version is already published, and stops if
     Guild has a newer published version, so an old tag never rolls an
     agent back. A failed run can be re-run.
   - It stops when an agent's code calls a GitHub operation that no
     credential policy allows for it in the review workspace, or that a
     DENY policy blocks (DENY wins over ALLOW). Fix the policy first (see
     [Credential policy](credentials.md#credential-policy)). Guild does
     not yet accept an API key for reading credential policies, so in this
     job the check is skipped with a warning; the local dry run below
     still makes it.
   - It runs the controller tests, publishes each new version, and waits
     until every reviewer and controller trigger runs the new version. It
     fails if it finds no trigger for an agent. A re-run with nothing new
     skips the tests and publishing but still waits for the triggers.

The workflow authenticates with an account API key owned by the
`linux-foundation` org, with the scopes
`agents:write,workspaces:read,integrations:read`. `agents:write` covers the
version lookups and publishing, `workspaces:read` the trigger list, and
`integrations:read` the credential list: without it the run stops with
"This credential lacks the integrations:read scope". No scope lets the key
read the credential policies yet: Guild answers an API key on that list
with "GUILD_API_KEY was rejected (Not authenticated)", whatever its
scopes. Guild keys cannot be edited, so a missing scope means a new key
(`guild api-key create --owner linux-foundation --scopes ...`). Whether
the key also reads Guild's npm registry is first tested by a release that
publishes a new version.
The key is in AWS Secrets Manager, not in a GitHub secret:
`/cloudops/managed-secrets/cloud/guild/lfx-review-agent-release-token` in
the LFX Product (Core) account (`450177423209`), `us-west-2`. The publish
job signs in to AWS through GitHub OIDC as the `lfx-review-agent-release`
role and reads the key into `GUILD_API_KEY`. To rotate the key, update the
secret; nothing changes in this repository.

The role must trust only the subject
`repo:linuxfoundation@1040002/lfx-review-agent@1408075593:environment:production`
and read only this secret, and no other role may read the secret. In particular,
the secret must not carry the `lfx-v2-github-actions=enabled` tag: that
tag lets the shared `lfx-v2-github-actions` role read it, whatever role
this workflow uses. The publish step runs `npm ci`, and package code there
can request a new OIDC token. With a role that reads one secret, signing
in again gives that code nothing it does not already have in
`GUILD_API_KEY`. A shared role, such as `lfx-v2-github-actions`, would give
it every secret that role can read, and would let every repository that
role trusts read this key.

This repository's OIDC tokens use immutable subjects, which carry the
organization and repository IDs, so a role that trusts
`repo:linuxfoundation/lfx-review-agent:...` refuses the token. `gh api
repos/linuxfoundation/lfx-review-agent/actions/oidc/customization/sub`
shows the setting: `use_immutable_subject` is `true`, and
`sub_claim_prefix` is the subject up to `:environment:production`.

The `production` environment requires a maintainer's approval and allows
only release tags. A pre-release does not publish until it is changed to
a release.

The publish job runs on the Node version in `.nvmrc`. Use the same version
for local builds (`nvm use`). Guild builds the agents on its own image
(`node:25-alpine` as of December 2026), whatever `.nvmrc` says. Tests that
pass on the `.nvmrc` version do not prove the code runs on Guild's older
Node, so avoid JavaScript features that Guild's version lacks.

A maintainer can run the same steps locally after `guild auth login`:

```bash
scripts/release.sh publish --dry-run   # Guild reads only, no tests
scripts/release.sh publish             # needs a clean working tree
```

Before releasing a change to the GitHub operations an agent calls, run the
dry run while signed in to Guild. It is the only run that checks the
credential policies until Guild accepts API keys for them. Unset
`GUILD_API_KEY` first: the Guild CLI uses an exported key instead of the
session, and the policy check then stops.

The manual commands are in [Publishing](https://github.com/linuxfoundation/lfx-review-agent/blob/main/controller/README.md#publishing).
