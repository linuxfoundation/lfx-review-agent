# Copyright The Linux Foundation and each contributor to LFX.
# SPDX-License-Identifier: MIT
# shellcheck shell=bash
#
# Shared trigger reads for the scripts in scripts/ that list Guild
# triggers. Source it; it needs WS, guild and jq. It sets REVIEWER and
# CONTROLLER and leaves AGENT to each script.

REVIEWER=linux-foundation~lfx-review-agent
CONTROLLER=linux-foundation~lfx-review-controller

# Print every trigger in the workspace as one JSON array, reading every page.
# Callers run it as `all=$(all_triggers)`, where bash turns `set -e` off, so
# each step returns its own failure instead of printing a partial list.
all_triggers() {
  local page all="[]" offset=0 limit=100
  while :; do
    page=$(guild --mode json trigger list --workspace "$WS" \
      --limit "$limit" --offset "$offset") || return
    all=$(printf '%s\n%s' "$all" "$page" |
      jq -c -s '.[0] + .[1].items') || return
    [ "$(jq -r '.pagination.has_more' <<<"$page")" = true ] || break
    offset=$((offset + limit))
  done
  printf '%s\n' "$all"
}

# Read a trigger array on stdin and print the onboarded repositories as a
# sorted JSON array. A repository is onboarded when it has an active
# `pull_request synchronize` webhook trigger for the Native reviewer, the
# controller or the optional REVIEW_AGENT.
onboarded_repos() {
  jq -c --arg ag "$REVIEWER" --arg controller "$CONTROLLER" \
    --arg selected "${REVIEW_AGENT:-$REVIEWER}" '
    [.[] | select(.type == "webhook" and .deactivated_at == null
      and .event_type == "pull_request" and .action == "synchronize"
      and (.agent.full_name == $ag or .agent.full_name == $controller
        or .agent.full_name == $selected))
      | .service_config.repo
      | select(test("^linuxfoundation/[A-Za-z0-9._-]+$"))]
    | unique'
}
