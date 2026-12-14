#!/usr/bin/env bash
# Copyright The Linux Foundation and each contributor to LFX.
# SPDX-License-Identifier: MIT
#
# Publishes the three Guild agents from a clean checkout, in order: the
# operations agent, the Native reviewer, then the controller. The Release
# workflow runs it when a maintainer publishes a GitHub release; see
# docs/releasing.md.
#
#   scripts/release.sh check              Check that the versions agree. No Guild access.
#   scripts/release.sh publish [--dry-run]
#                                         Check, test, and publish each agent whose
#                                         version is not published yet.
#
# publish needs a Guild login: GUILD_API_KEY (an org API key) in CI, or
# `guild auth login` locally. --dry-run makes only read calls to Guild, runs
# no install or tests, and prints what it would publish.
#
# scripts/test-release.sh sources this file to test its functions offline.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

owner=linux-foundation
workspace=$owner~lfx-reviews
integration=$owner~lfx-one-github
# Guild's TypeScript runtime supplies zod, and its build rejects a lockfile
# with another version (CLAUDE.md, "Editing controller/").
runtime_zod=4.6.7
message="Release ${RELEASE_TAG:-$(git describe --tags --always)}"

fail() { echo "::error::$*" >&2; exit 1; }

# Runs a Guild list command page by page and prints every item as one JSON
# array, so no list is cut off at the first page. A list that changes while
# it is read (a trigger created or deleted) can repeat or skip a row, so the
# read is retried until its unique ids match the total Guild reports.
list_all() {
  local attempt offset page items count total
  for attempt in 1 2 3; do
    offset=0 items='[]'
    while :; do
      page=$("$@" --limit 500 --offset "$offset" --mode json --non-interactive) || return 1
      count=$(jq -er '.items | arrays | length' <<< "$page") || {
        echo "::error::No items array in the output of: $*" >&2
        return 1
      }
      # On stdin, not as an argument: a long list passes Linux's 128 KB limit.
      items=$(printf '%s\n%s\n' "$items" "$page" | jq -cs '.[0] + .[1].items') || return 1
      case $(jq -r .pagination.has_more <<< "$page") in
        false) break ;;
        true) ((count > 0)) || { echo "::error::Empty page with more to read from: $*" >&2; return 1; } ;;
        *) echo "::error::No pagination in the output of: $*" >&2; return 1 ;;
      esac
      offset=$((offset + count))
    done
    total=$(jq -r .pagination.total_count <<< "$page")
    if [[ $(jq 'unique_by(.id) | length' <<< "$items") == "$total" ]]; then
      jq -c 'unique_by(.id)' <<< "$items"
      return
    fi
    echo "The list changed while it was read (attempt $attempt): $*" >&2
  done
  echo "::error::The list kept changing while it was read: $*" >&2
  return 1
}

# shellcheck disable=SC2016 # the backticks are literal
prompt_version=$(sed -nE '/review agent version \*\*`[0-9]+\.[0-9]+\.[0-9]+`\*\*/{
  s/.*\*\*`([0-9]+\.[0-9]+\.[0-9]+)`\*\*.*/\1/p
  q
}' PROMPT.md)
ops_pin=$(ruby -ryaml -e '
  pins = Array(YAML.safe_load(File.read("guild.yaml"))["sub_agents"]).select { |a| a["name"] == "linux-foundation~lfx-review-operations" }
  abort "Expected one operations agent pin in guild.yaml" unless pins.size == 1
  puts pins.first["version"]')
ops_version=$(sed -nE 's/^ops_version=([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' controller/stage-operations.sh)
calls=$(sed -nE 's/.*"@guildai\/linux-foundation~lfx-review-agent@([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' controller/agent.ts)
controller_version=$(jq -r .version controller/package.json)
lock_versions=$(jq -r '[.version, .packages[""].version] | unique | join(" ")' controller/package-lock.json)
lock_zod=$(jq -r '.packages["node_modules/zod"].version' controller/package-lock.json)

check() {
  local problems=()
  [[ $prompt_version ]] || problems+=("No version in the \"Agent version\" section of PROMPT.md.")
  [[ $ops_pin == "$ops_version" ]] ||
    problems+=("guild.yaml pins the operations agent at $ops_pin, but controller/stage-operations.sh stages $ops_version.")
  [[ $calls == "$prompt_version" ]] ||
    problems+=("controller/agent.ts calls reviewer ${calls:-(none)}, but PROMPT.md is $prompt_version.")
  [[ $lock_versions == "$controller_version" ]] ||
    problems+=("controller/package-lock.json has version $lock_versions, but package.json has $controller_version.")
  [[ $lock_zod == "$runtime_zod" ]] ||
    problems+=("controller/package-lock.json locks zod $lock_zod; Guild's runtime requires $runtime_zod.")
  if ((${#problems[@]})); then
    printf '::error::%s\n' "${problems[@]}" >&2
    exit 1
  fi
  echo "Operations agent $ops_version, reviewer $prompt_version, controller $controller_version."
}

# Prints "newer" when Guild has a published version above this one (checked
# first, so re-running an old release stops even when its own version is
# published), "published" when this version is, and "new" otherwise.
state() {
  local agent=$1 version=$2 versions
  versions=$(list_all guild agent versions "$owner~$agent") ||
    fail "Could not list the versions of $owner~$agent."
  jq -r --arg v "$version" '
    [.[] | select(.status == "PUBLISHED") | .version_number] as $published
    | if ($published | map(split(".") | map(tonumber)) | max // [0]) > ($v | split(".") | map(tonumber))
        then "newer"
      elif ($published | index($v)) then "published"
      else "new" end' <<< "$versions"
}

# Each operation an agent's code calls must be allowed for it in the review
# workspace. A grant is a manual step ("Agent grants" in docs/credentials.md), so stop before
# publishing code that would call an operation the credential refuses.
#
# A matching DENY policy wins over any ALLOW (docs.guild.ai/platform/
# credential-policies). Both decisions match the same way: a policy that
# omits agents, workspaces or operations applies to all of them, and
# operations match as globs. A DENY that hides some of its agents or
# workspaces from this key counts as matching; an ALLOW counts only for
# the agents and workspaces it shows, so an empty list with hidden entries
# grants nothing.
#
# Guild's policy list (GET /credentials/{id}/policies) accepts only a signed-in
# session, not an API key: it answers an API key with 401 even when the
# credential list just accepted the same key. In GitHub Actions the policy
# check is then skipped with a warning, and a maintainer runs the dry run
# locally instead (docs/releasing.md). A local run fails instead, since an
# exported GUILD_API_KEY would otherwise skip the one run that checks the
# grants. Any other failure still stops the release.
check_operations() {
  local credentials credential policies errors missing=() agent file used result gap denied
  credentials=$(list_all guild credentials list --owner "$owner" --search lfx-one-github) ||
    fail "Could not list the $owner credentials."
  credential=$(jq -r --arg i "$integration" '[.[] | select(.integration.full_name == $i) | .id]
    | if length == 1 then .[0] else empty end' <<< "$credentials")
  [[ $credential ]] || fail "Expected one $integration credential."
  errors=$(mktemp)
  if ! policies=$(list_all guild credentials policy list "$credential" 2> "$errors"); then
    cat "$errors" >&2
    if [[ ${GUILD_API_KEY:-} ]] && grep -q 'GUILD_API_KEY was rejected' "$errors"; then
      rm -f -- "$errors"
      if [[ ${GITHUB_ACTIONS:-} != true ]]; then
        fail "Guild does not accept an API key for credential policies. Unset GUILD_API_KEY and run again signed in with guild auth login."
      fi
      echo "::warning::Guild does not accept an API key for credential policies, so the grants were not checked. Run scripts/release.sh publish --dry-run while signed in to Guild before releasing a change to the GitHub operations an agent calls."
      return 0
    fi
    rm -f -- "$errors"
    fail "Could not list the policies of credential $credential."
  fi
  rm -f -- "$errors"
  for pair in lfx-review-agent:guild.yaml lfx-review-operations:controller/review-operations.ts \
      lfx-review-controller:controller/agent.ts; do
    agent=${pair%%:*} file=${pair#*:}
    used=$(grep -oE 'lfx_one_github_[a-z_]+' "$file" | sed 's/^lfx_one_github_//' | sort -u)
    result=$(jq -r --arg a "$owner~$agent" --arg w "${workspace#*~}" --arg used "$used" '
      def listed(list; field; value; hidden_count):
        (list // []) as $l | (($l | length) == 0 and (hidden_count // 0) == 0) or any($l[]; .[field] == value);
      def hidden(count): (count // 0) > 0;
      def glob: "^" + (gsub("(?<c>[.+^$(){}|\\\\])"; "\\\(.c)") | gsub("\\*"; ".*") | gsub("\\?"; ".") | gsub("\\[!"; "[^")) + "$";
      def covers($op): (.operations // ["*"]) as $p | any($p[]; . as $g | $op | test($g | glob));
      ($used | split("\n") | map(select(length > 0))) as $ops
      | [.[] | select(.decision == "ALLOW"
          and listed(.agents; "full_name"; $a; .hidden_agent_count)
          and listed(.workspaces; "name"; $w; .hidden_workspace_count))] as $allow
      | [.[] | select(.decision == "DENY"
          and (listed(.agents; "full_name"; $a; 0) or hidden(.hidden_agent_count))
          and (listed(.workspaces; "name"; $w; 0) or hidden(.hidden_workspace_count)))] as $deny
      | [$ops[] | select(. as $op | $allow | any(.[]; covers($op)) | not)] as $gap
      | [$ops[] | select(. as $op | $deny | any(.[]; covers($op)))] as $denied
      | "\($gap | join(","))|\($denied | join(","))"' <<< "$policies") ||
      fail "Could not read the policies of credential $credential."
    IFS='|' read -r gap denied <<< "$result"
    [[ -z $gap ]] || missing+=("Not allowed in $workspace for $agent: $gap. Add a credential policy (controller/README.md), then run the release again.")
    [[ -z $denied ]] || missing+=("Denied in $workspace for $agent: $denied. A DENY credential policy wins over any ALLOW; remove or narrow it, then run the release again.")
  done
  if ((${#missing[@]})); then
    printf '::error::%s\n' "${missing[@]}" >&2
    exit 1
  fi
}

# In CI, npm reads Guild's registry with the API key; only a release that
# publishes a new version reaches this. Locally, npm uses the maintainer's own
# registry login.
npm_login() {
  [[ ${GUILD_API_KEY:-} && -z ${NPM_CONFIG_USERCONFIG:-} ]] || return 0
  NPM_CONFIG_USERCONFIG=$(mktemp)
  export NPM_CONFIG_USERCONFIG
  # The file holds the API key; remove it however the script ends.
  trap 'rm -f -- "$NPM_CONFIG_USERCONFIG"' EXIT
  printf '%s\n' "@guildai:registry=https://app.guild.ai/npm/" "@guildai-services:registry=https://app.guild.ai/npm/" \
    "//app.guild.ai/npm/:_authToken=$GUILD_API_KEY" > "$NPM_CONFIG_USERCONFIG"
}

run_tests() {
  (cd controller && npm ci && npm test)
}

publish_operations() {
  local stage
  stage=$(bash controller/stage-operations.sh)
  (cd "$stage" && npm ci && npm run build)
  guild agent save "$owner~lfx-review-operations" --path "$stage" --no-bump --force --publish \
    --version-number "$ops_version" -m "$message" --non-interactive
  rm -rf -- "$stage"
}

publish_reviewer() {
  # The whole repository is the Native agent's source. Guild skips
  # node_modules, dist, .npmrc and ignored files.
  guild agent save "$owner~lfx-review-agent" --path . --no-bump --force --publish \
    --version-number "$prompt_version" -m "$message" --non-interactive
}

publish_controller() {
  guild agent save "$owner~lfx-review-controller" --path controller --no-bump --force --publish \
    --version-number "$controller_version" -m "$message" --non-interactive
}

# The workspace installs auto-update, so the triggers move to a published
# version on their own. Wait until every trigger for the agent runs it.
wait_for_triggers() {
  local agent=$1 version=$2 triggers matched stale
  for _ in $(seq 30); do
    triggers=$(list_all guild trigger list --workspace "$workspace") ||
      fail "Could not list the triggers in $workspace."
    # Zero matches would make the stale count 0 and pass without checking.
    matched=$(jq -r --arg a "$agent" '[.[] | select(.workspace_agent.agent.name == $a)] | length' <<< "$triggers")
    ((matched > 0)) || fail "No $agent triggers found in $workspace."
    stale=$(jq -r --arg a "$agent" --arg v "$version" '[.[]
      | select(.workspace_agent.agent.name == $a and .workspace_agent.agent_version.version_number != $v)] | length' <<< "$triggers")
    if [[ $stale == 0 ]]; then
      echo "Every $agent trigger runs $version."
      return
    fi
    echo "$stale $agent triggers are not on $version yet."
    sleep 10
  done
  fail "$stale $agent triggers still do not run $version. Check the workspace agent in Guild."
}

# guild agent save uploads the working tree, so an uncommitted edit would be
# published under the checked-in version, and a later release would skip it.
require_clean_tree() {
  [[ -z $(git status --porcelain) ]] ||
    fail "The working tree has uncommitted changes. Commit or stash them, or use --dry-run."
}

publish() {
  local dry_run=$1 agent version current steps=()
  check
  [[ $dry_run == true ]] || require_clean_tree
  guild auth status --non-interactive > /dev/null || fail "Not signed in to Guild. Run guild auth login; the Release workflow sets GUILD_API_KEY itself."
  for entry in "lfx-review-operations $ops_version operations" "lfx-review-agent $prompt_version reviewer" \
      "lfx-review-controller $controller_version controller"; do
    read -r agent version step <<< "$entry"
    current=$(state "$agent" "$version")
    case $current in
      published) echo "$owner~$agent $version is already published; skipping it." ;;
      newer) fail "$owner~$agent has a published version newer than $version. Release a tag from current main." ;;
      new) echo "$owner~$agent $version will be published."; steps+=("$step") ;;
    esac
  done
  # Run even when nothing is new, so a release of an already published tag
  # still tests the Guild reads the API key needs. The npm registry read is
  # tested only when something is published.
  check_operations
  if ((${#steps[@]} == 0)); then
    echo "Nothing to publish."
  elif [[ $dry_run == true ]]; then
    echo "Dry run: would publish ${steps[*]}."
  else
    npm_login
    run_tests
  fi
  [[ $dry_run == false ]] || return 0
  for step in ${steps[@]+"${steps[@]}"}; do
    "publish_$step"
  done
  # Also on a re-run that publishes nothing: a run that timed out here must
  # not pass on the next attempt without checking again.
  wait_for_triggers lfx-review-agent "$prompt_version"
  wait_for_triggers lfx-review-controller "$controller_version"
}

[[ ${BASH_SOURCE[0]} == "$0" ]] || return 0
case "${1:-}" in
  check) check ;;
  publish)
    case "${2:-}" in
      "") publish false ;;
      --dry-run) publish true ;;
      *) fail "Unknown option $2" ;;
    esac
    ;;
  *) echo "Usage: scripts/release.sh check | publish [--dry-run]" >&2; exit 2 ;;
esac
