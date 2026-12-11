#!/usr/bin/env bash
# Copyright The Linux Foundation and each contributor to LFX.
# SPDX-License-Identifier: MIT
#
# Offline tests for scripts/release.sh. A stub `guild` on PATH serves fixture
# lists, so no Guild access is needed. Run: bash scripts/test-release.sh
set -uo pipefail
cd "$(dirname "$0")/.."

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/bin"
failures=0

# The stub answers list commands from $work/<name>.json (a JSON array of
# items), honouring --limit and --offset with a page cap of $STUB_CAP. A
# fixture file holding an object is printed as is, for malformed output.
cat > "$work/bin/guild" <<'STUB'
#!/usr/bin/env bash
case "$1 $2" in
  "agent versions") name=versions ;;
  "trigger list") name=triggers ;;
  "credentials list") name=credentials ;;
  "credentials policy") name=policies ;;
  *) echo "stub guild: unexpected $*" >&2; exit 1 ;;
esac
# STUB_FAIL_POLICIES makes the policy list fail: "api-key" with Guild's API key
# rejection, anything else with another error.
if [[ $name == policies && ${STUB_FAIL_POLICIES:-} ]]; then
  if [[ $STUB_FAIL_POLICIES == api-key ]]; then
    echo '{"success":false,"error":"GUILD_API_KEY was rejected (Not authenticated). The key may be invalid, or this command may not accept API keys yet."}' >&2
  else
    echo '{"success":false,"error":"Internal server error"}' >&2
  fi
  exit 1
fi
limit=20 offset=0
while (($#)); do
  case $1 in --limit) limit=$2; shift ;; --offset) offset=$2; shift ;; esac
  shift
done
file=$STUB_DIR/$name.json
if jq -e 'type == "object"' "$file" > /dev/null; then cat "$file"; exit; fi
jq -c --argjson o "$offset" --argjson l "$limit" --argjson cap "${STUB_CAP:-500}" '
  ([$l, $cap] | min) as $size | length as $total
  | {items: .[$o:$o + $size], pagination: {has_more: ($o + $size < $total), limit: $size, offset: $o, total_count: $total}}' "$file"
STUB
chmod +x "$work/bin/guild"
export PATH="$work/bin:$PATH" STUB_DIR=$work

# Runs one case in a subshell with release.sh sourced. expect is "ok" or
# "fail"; pattern must appear in the combined output.
run() {
  local name=$1 expect=$2 pattern=$3 code=$4 out status
  out=$( (
    # shellcheck source=scripts/release.sh
    source scripts/release.sh
    # shellcheck disable=SC2329 # replaces the poll delay in wait_for_triggers
    sleep() { :; }
    eval "$code"
  ) 2>&1)
  status=$?
  if { [[ $expect == ok ]] && ((status != 0)); } || { [[ $expect == fail ]] && ((status == 0)); } ||
      ! grep -qF -- "$pattern" <<< "$out"; then
    echo "FAIL $name (exit $status)"
    # shellcheck disable=SC2001 # indents every line of the output
    sed 's/^/    /' <<< "$out"
    failures=$((failures + 1))
  else
    echo "ok   $name"
  fi
}

versions() {
  jq -n --args '[$ARGS.positional[] | split(":") | {id: .[0], version_number: .[0], status: .[1]}]' "$@" \
    > "$work/versions.json"
}

# list_all
jq -n '[range(120) | {id: ., n: .}]' > "$work/versions.json"
run "list_all reads every page under a 50-row cap" ok "120 120" \
  'STUB_CAP=50 list_all guild agent versions x | jq -r "[length, (map(.id) | unique | length)] | join(\" \")"'
echo '{"pagination": {"has_more": false, "total_count": 0}}' > "$work/versions.json"
run "list_all fails on a page without items" fail "No items array" 'list_all guild agent versions x'
echo '{"items": [], "pagination": {"has_more": true, "total_count": 5}}' > "$work/versions.json"
run "list_all fails on an empty page with more to read" fail "Empty page" 'list_all guild agent versions x'
echo '{"items": [{"id": 1}]}' > "$work/versions.json"
run "list_all fails without pagination" fail "No pagination" 'list_all guild agent versions x'

# state
versions 0.1.4:PUBLISHED 0.1.5:PUBLISHED 0.1.6:DRAFT
run "state: this version is the newest published" ok "published" 'state agent 0.1.5'
run "state: an older published version reports newer" ok "newer" 'state agent 0.1.4'
# shellcheck disable=SC2016 # state runs inside the case, not here
run "state: an unpublished version is new" ok "[new]" 'echo "[$(state agent 0.1.6)]"'
versions 0.1.9:PUBLISHED 0.1.10:PUBLISHED
run "state: versions compare as numbers" ok "newer" 'state agent 0.1.9'

# wait_for_triggers
trigger() { jq -nc --arg a "$1" --arg v "$2" --arg id "$3" \
  '{id: $id, workspace_agent: {agent: {name: $a}, agent_version: {version_number: $v}}}'; }
{ trigger lfx-review-agent 0.1.40 1; trigger lfx-review-controller 0.1.16 2; } | jq -s . > "$work/triggers.json"
run "wait_for_triggers passes when every trigger runs the version" ok "Every lfx-review-agent trigger runs 0.1.40" \
  'wait_for_triggers lfx-review-agent 0.1.40'
run "wait_for_triggers fails when no trigger matches" fail "No lfx-review-other triggers" \
  'wait_for_triggers lfx-review-other 0.1.40'
run "wait_for_triggers fails when a trigger stays behind" fail "still do not run 0.1.17" \
  'wait_for_triggers lfx-review-controller 0.1.17'

# check_operations: the reviewer, operations agent and controller each use
# the operations in their source files; one ALLOW per agent grants them.
echo '[{"id": "cred", "integration": {"full_name": "linux-foundation~lfx-one-github"}}]' > "$work/credentials.json"
allow_all() {
  local agent file
  for pair in lfx-review-agent:guild.yaml lfx-review-operations:controller/review-operations.ts \
      lfx-review-controller:controller/agent.ts; do
    agent=${pair%%:*} file=${pair#*:}
    grep -oE 'lfx_one_github_[a-z_]+' "$file" | sed 's/^lfx_one_github_//' | sort -u |
      jq -R . | jq -sc --arg a "linux-foundation~$agent" \
        '{decision: "ALLOW", agents: [{full_name: $a}], workspaces: [{name: "lfx-reviews"}], operations: .}'
  done
}
op=$(grep -oE 'lfx_one_github_[a-z_]+' controller/agent.ts | sed 's/^lfx_one_github_//' | sort -u | head -1)
# list_all removes rows with the same id, so give each policy its own.
with_ids() { jq -s 'to_entries | map(.value + {id: (.key | tostring)})'; }
policies() { { allow_all; for extra in "$@"; do echo "$extra"; done; } | with_ids > "$work/policies.json"; }

policies
run "check_operations passes when every operation is allowed" ok "" 'check_operations'
allow_all | tail -n +2 | with_ids > "$work/policies.json"
run "check_operations fails when an operation is not allowed" fail "Not allowed in linux-foundation~lfx-reviews for lfx-review-agent" \
  'check_operations'
# An ALLOW that lists no agents or workspaces and omits operations grants all.
echo '[{"id": "0", "decision": "ALLOW", "agents": [], "workspaces": []}]' > "$work/policies.json"
run "check_operations treats an unscoped ALLOW as global" ok "" 'check_operations'
allow_all | tail -n +2 | with_ids > "$work/policies.json"
jq '. + [{id: "glob", decision: "ALLOW", agents: [{full_name: "linux-foundation~lfx-review-agent"}],
  workspaces: [{name: "lfx-reviews"}], operations: ["*_*"]}]' "$work/policies.json" > "$work/p.json" &&
  mv "$work/p.json" "$work/policies.json"
run "check_operations matches ALLOW operations as globs" ok "" 'check_operations'
allow_all | tail -n +2 | with_ids > "$work/policies.json"
jq '. + [{id: "hidden", decision: "ALLOW", agents: [{full_name: "linux-foundation~other"}],
  hidden_agent_count: 1, workspaces: [{name: "lfx-reviews"}]}]' "$work/policies.json" > "$work/p.json" &&
  mv "$work/p.json" "$work/policies.json"
run "check_operations does not count an ALLOW with hidden agents" fail "Not allowed in" 'check_operations'
allow_all | tail -n +2 | with_ids > "$work/policies.json"
jq '. + [{id: "allhidden", decision: "ALLOW", agents: [], hidden_agent_count: 1, workspaces: []}]' \
  "$work/policies.json" > "$work/p.json" && mv "$work/p.json" "$work/policies.json"
run "check_operations does not read an ALLOW with only hidden agents as global" fail "Not allowed in" 'check_operations'
policies "{\"decision\": \"DENY\", \"agents\": [{\"full_name\": \"linux-foundation~lfx-review-controller\"}], \"workspaces\": [{\"name\": \"lfx-reviews\"}], \"operations\": [\"$op\"]}"
run "check_operations fails on a matching DENY" fail "Denied in linux-foundation~lfx-reviews for lfx-review-controller: $op" \
  'check_operations'
policies '{"decision": "DENY", "operations": ["*"]}'
run "check_operations treats an unscoped DENY as global" fail "Denied in" 'check_operations'
policies "{\"decision\": \"DENY\", \"workspaces\": [{\"name\": \"lfx-reviews\"}], \"operations\": [\"${op%%_*}_*\"]}"
run "check_operations matches DENY operations as globs" fail "lfx-review-controller: $op" 'check_operations'
policies '{"decision": "DENY", "operations": ["[!a-z]*"]}'
run "check_operations reads a negated glob class as fnmatch does" ok "" 'check_operations'
policies "{\"decision\": \"DENY\", \"agents\": [{\"full_name\": \"linux-foundation~lfx-review-controller\"}], \"operations\": [\"[!x]*\"]}"
run "check_operations matches a negated glob class" fail "lfx-review-controller: $op" 'check_operations'
policies '{"decision": "DENY", "agents": [{"full_name": "linux-foundation~other"}], "operations": ["*"]}'
run "check_operations ignores a DENY for another agent" ok "" 'check_operations'
policies '{"decision": "DENY", "agents": [{"full_name": "linux-foundation~other"}], "hidden_agent_count": 1, "operations": ["*"]}'
run "check_operations counts a DENY with hidden agents as matching" fail "Denied in" 'check_operations'

# The policy list rejects API keys: skip with a warning in GitHub Actions,
# fail otherwise. Each case sets GITHUB_ACTIONS, which CI itself sets.
policies
run "check_operations warns and skips when the policy list rejects the API key" ok "::warning::Guild does not accept an API key" \
  'GITHUB_ACTIONS=true GUILD_API_KEY=x STUB_FAIL_POLICIES=api-key check_operations'
run "check_operations fails on an API key rejection outside GitHub Actions" fail "Could not list the policies" \
  'unset GITHUB_ACTIONS; GUILD_API_KEY=x STUB_FAIL_POLICIES=api-key check_operations'
run "check_operations fails on an API key rejection without an API key" fail "Could not list the policies" \
  'unset GUILD_API_KEY; GITHUB_ACTIONS=true STUB_FAIL_POLICIES=api-key check_operations'
run "check_operations fails on another policy list error" fail "Could not list the policies" \
  'GITHUB_ACTIONS=true GUILD_API_KEY=x STUB_FAIL_POLICIES=other check_operations'

# require_clean_tree
git init -q "$work/repo"
run "require_clean_tree passes in a clean tree" ok "" "cd '$work/repo' && require_clean_tree"
touch "$work/repo/edit"
run "require_clean_tree fails with an uncommitted file" fail "uncommitted changes" "cd '$work/repo' && require_clean_tree"

# npm_login removes its temporary npmrc when the script exits
# shellcheck disable=SC2016 # the case runs in the sourced subshell
run "npm_login removes the temporary npmrc on exit" ok "gone" '
  cfg=$( (unset NPM_CONFIG_USERCONFIG; GUILD_API_KEY=id:secret; npm_login; echo "$NPM_CONFIG_USERCONFIG") )
  [[ -n $cfg && ! -e $cfg ]] && echo gone'

if ((failures)); then
  echo "$failures failed"
  exit 1
fi
echo "All release.sh tests passed."
