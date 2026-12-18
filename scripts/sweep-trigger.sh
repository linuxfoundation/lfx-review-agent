#!/usr/bin/env bash
# Copyright The Linux Foundation and each contributor to LFX.
# SPDX-License-Identifier: MIT
#
# Set the sweep trigger's repository list and schedule
# (docs/triggers.md).
# The list is built from the workspace's active `pull_request synchronize`
# triggers for the Native reviewer, controller and optional REVIEW_AGENT.
# Onboarding is the source of truth. Rerun it after onboarding a repository.
#
# Usage: WS=<workspace-id> scripts/sweep-trigger.sh [--apply]
#   Without --apply, prints what it would do and changes nothing.
#   REVIEW_AGENT=<agent> also includes that agent's triggers; optional.
#   The Native reviewer and controller are always included.
#
# An existing trigger keeps its active or inactive state; change that with
# `guild trigger activate|deactivate`. A new trigger starts active and runs
# at the MINUTES below, which starts live reviews. With no
# synchronize trigger left, --apply deactivates the sweep.
# Never write the repository list to a file in this repository.
set -euo pipefail

# Sets REVIEWER and CONTROLLER; defines all_triggers and onboarded_repos.
# shellcheck source-path=SCRIPTDIR source=lib/triggers.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/triggers.sh"
AGENT=$REVIEWER
SOURCE_AGENT=${REVIEW_AGENT:-$AGENT}
NAME="lfx-review-agent sweep"
# Four runs an hour. Each run reviews at most one PR (PROMPT.md, Step 0.3).
# Runs can overlap; gate B (PROMPT.md, Step 1.5) stops a second review
# of the same PR.
MINUTES=2,17,32,47

: "${WS:?set WS to the Guild workspace ID}"
apply=false
case "${1-}" in
  "") ;;
  --apply) apply=true ;;
  *) echo "usage: WS=<workspace-id> $0 [--apply]" >&2; exit 2 ;;
esac
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

all=$(all_triggers)
input=$(onboarded_repos <<<"$all" |
  jq -c '{lfx_review_agent_event: "sweep", repos: .}')
count=$(jq '.repos | length' <<<"$input")

ids=$(jq -r --arg ag "$AGENT" --arg n "$NAME" \
  '.[] | select(.type == "time" and .name == $n
    and .agent.full_name == $ag) | .id' <<<"$all")
if [ "$(printf '%s' "$ids" | grep -c .)" -gt 1 ]; then
  echo "more than one \"$NAME\" trigger; fix that by hand first" >&2
  exit 1
fi

# With no repository left, the sweep would keep its old list: stop it.
if [ "$count" = 0 ]; then
  echo "no active synchronize triggers for $AGENT, $CONTROLLER or $SOURCE_AGENT; nothing to sweep" >&2
  [ -n "$ids" ] || exit 1
  echo "deactivate  $NAME ($ids)"
  if $apply; then
    guild trigger deactivate "$ids" >/dev/null
  else
    echo "dry run; rerun with --apply to change the trigger"
  fi
  exit 0
fi

echo "repos: $count"
if [ -n "$ids" ]; then
  echo "update  $NAME ($ids), hourly at minutes $MINUTES"
  $apply && guild trigger update "$ids" --input "$input" \
    --frequency HOURLY --minutes-of-hour "$MINUTES" >/dev/null
else
  echo "create  $NAME (hourly at minutes $MINUTES)"
  $apply && guild trigger create \
    --workspace "$WS" \
    --type time \
    --agent "$AGENT" \
    --name "$NAME" \
    --frequency HOURLY \
    --minutes-of-hour "$MINUTES" \
    --input "$input" >/dev/null
fi
$apply || echo "dry run; rerun with --apply to change the trigger"
