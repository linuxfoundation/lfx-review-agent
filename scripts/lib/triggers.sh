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
  local page count all="[]" offset=0 limit=100
  while :; do
    page=$(guild --mode json trigger list --workspace "$WS" \
      --limit "$limit" --offset "$offset") || return
    count=$(jq -es 'select(length == 1) | .[0].items | arrays | length' <<<"$page") || {
      echo "expected one trigger page with an items array at offset $offset" >&2
      return 1
    }
    all=$(printf '%s\n%s' "$all" "$page" |
      jq -c -s '.[0] + .[1].items') || return
    case $(jq -c '.pagination.has_more' <<<"$page") in
      false) break ;;
      true)
        if [ "$count" -eq 0 ]; then
          echo "empty trigger page with more to read at offset $offset" >&2
          return 1
        fi ;;
      *)
        echo "invalid trigger pagination at offset $offset" >&2
        return 1 ;;
    esac
    # Guild can return fewer triggers than the requested limit.
    offset=$((offset + count))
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
