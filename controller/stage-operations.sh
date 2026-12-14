#!/usr/bin/env bash
# Copyright The Linux Foundation and each contributor to LFX.
# SPDX-License-Identifier: MIT
set -euo pipefail
cd "$(dirname "$0")"
ops_version=0.1.8
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
# Keep staged files and package rewrites in sync with .github/workflows/agent-version-check.yml.
cp review-operations.ts "$stage/agent.ts"
cp metadata.ts preflight.ts tsconfig.json package{,-lock}.json "$stage/"
cp OPERATIONS.md "$stage/README.md"
cd "$stage"
node --input-type=module - "$ops_version" <<'JS'
import fs from "node:fs";
for (const path of ["package.json", "package-lock.json"]) {
  const pkg = JSON.parse(fs.readFileSync(path));
  const identity = {name:"@guildai/linux-foundation~lfx-review-operations", version:process.argv[2]};
  Object.assign(pkg, identity);
  if (pkg.packages) Object.assign(pkg.packages[""], identity);
  if (pkg.scripts) {
    pkg.description = "GitHub review claims, submission, verification and recap for the LFX review agent.";
    delete pkg.scripts.test;
  }
  fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
}
JS
# The Guild CLI warns "Agent will use legacy dependency installation" when
# package-lock.json is not tracked in git. Add it to a repository's index here
# so its check passes; Guild never uploads .git. -f adds it even when a global
# git ignore file lists lockfiles. stdout carries only the path.
git init -q
git add -f package-lock.json
trap - EXIT
echo "$stage"
