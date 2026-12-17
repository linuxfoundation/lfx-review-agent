#!/usr/bin/env bash
# Copyright The Linux Foundation and each contributor to LFX.
# SPDX-License-Identifier: MIT
#
# Print the repositories onboarded to the review agent, one per line.
# A repository is onboarded when it has an active `pull_request synchronize`
# webhook trigger for the Native reviewer, the controller or the optional
# REVIEW_AGENT: the same rule scripts/sweep-trigger.sh uses for the sweep's
# list. Read-only; it changes no trigger.
#
# Usage: WS=<workspace-id> scripts/onboarded-repos.sh
#   REVIEW_AGENT=<agent> also includes that agent's triggers; optional.
set -euo pipefail

AGENT=linux-foundation~lfx-review-agent
CONTROLLER=linux-foundation~lfx-review-controller
SOURCE_AGENT=${REVIEW_AGENT:-$AGENT}

: "${WS:?set WS to the Guild workspace ID}"
[ $# -eq 0 ] || { echo "usage: WS=<workspace-id> $0" >&2; exit 2; }
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

# Read every page of the workspace's triggers into one JSON array.
PAGE=100
all="[]"
offset=0
while :; do
  page=$(guild --mode json trigger list --workspace "$WS" \
    --limit "$PAGE" --offset "$offset")
  all=$(printf '%s\n%s' "$all" "$page" | jq -c -s '.[0] + .[1].items')
  [ "$(jq -r '.pagination.has_more' <<<"$page")" = true ] || break
  offset=$((offset + PAGE))
done

jq -r --arg ag "$AGENT" --arg controller "$CONTROLLER" --arg selected "$SOURCE_AGENT" '
  [.[] | select(.type == "webhook" and .deactivated_at == null
    and .event_type == "pull_request" and .action == "synchronize"
    and (.agent.full_name == $ag or .agent.full_name == $controller
      or .agent.full_name == $selected))
    | .service_config.repo
    | select(test("^linuxfoundation/[A-Za-z0-9._-]+$"))]
  | unique | .[]' <<<"$all"
