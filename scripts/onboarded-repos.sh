#!/usr/bin/env bash
# Copyright The Linux Foundation and each contributor to LFX.
# SPDX-License-Identifier: MIT
#
# Print the repositories onboarded to the review agent, one per line.
# A repository is onboarded when it has an active `pull_request synchronize`
# webhook trigger for the Native reviewer, the controller or the optional
# REVIEW_AGENT. scripts/sweep-trigger.sh builds the sweep's list with the same
# rule, from scripts/lib/triggers.sh. Read-only; it changes no trigger.
#
# Usage: WS=<workspace-id> scripts/onboarded-repos.sh
#   REVIEW_AGENT=<agent> also includes that agent's triggers; optional.
set -euo pipefail

# Defines all_triggers and onboarded_repos.
# shellcheck source-path=SCRIPTDIR source=lib/triggers.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/triggers.sh"

: "${WS:?set WS to the Guild workspace ID}"
[ $# -eq 0 ] || { echo "usage: WS=<workspace-id> $0" >&2; exit 2; }
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

all=$(all_triggers)
onboarded_repos <<<"$all" | jq -r '.[]'
