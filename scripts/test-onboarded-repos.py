# Copyright The Linux Foundation and each contributor to LFX.
# SPDX-License-Identifier: MIT
import json
import os
from pathlib import Path
import subprocess
import tempfile

native = "linux-foundation~lfx-review-agent"
controller = "linux-foundation~lfx-review-controller"
def trigger(repo, agent=native, **overrides):
    return {"type": "webhook", "deactivated_at": None, "event_type": "pull_request",
            "action": "synchronize", "agent": {"full_name": agent},
            "service_config": {"repo": "linuxfoundation/" + repo}, **overrides}

# Two pages: the second holds a repository the first page does not.
pages = [
    [trigger("existing"), trigger("pilot", controller), trigger("both"),
     trigger("both", controller), trigger("inactive", deactivated_at="2026-11-04"),
     trigger("other", "linux-foundation~other"), trigger("opened", action="opened")],
    [trigger("issue", event_type="issues"), trigger("time", type="time"),
     trigger("outside", service_config={"repo": "other/repo"}), trigger("later")],
]
script = Path(__file__).with_name("onboarded-repos.sh")
with tempfile.TemporaryDirectory() as directory:
    tmp = Path(directory)
    for number, items in enumerate(pages):
        has_more = number < len(pages) - 1
        (tmp / f"page-{number * 100}").write_text(
            json.dumps({"items": items, "pagination": {"has_more": has_more}}))
    # Any call other than `trigger list` is recorded, so the test can prove
    # the script makes none. GUILD_FAIL fails every page read after the first.
    (tmp / "guild").write_text(
        '#!/bin/sh\n'
        'if [ "$4" != list ]; then echo "$@" >> "$FIXTURES/writes"; exit 1; fi\n'
        'while [ $# -gt 0 ]; do\n'
        '  if [ "$1" = --offset ]; then\n'
        '    [ -n "$GUILD_FAIL" ] && [ "$2" != 0 ] && exit 1\n'
        '    cat "$FIXTURES/page-$2"\n'
        '  fi\n'
        '  shift\n'
        'done\n')
    (tmp / "guild").chmod(0o755)
    env = {**os.environ, "PATH": str(tmp) + os.pathsep + os.environ["PATH"],
           "WS": "offline", "FIXTURES": str(tmp)}
    env.pop("REVIEW_AGENT", None)
    out = subprocess.run(["bash", str(script)], env=env, check=True,
                         capture_output=True, text=True).stdout
    assert out.splitlines() == ["linuxfoundation/both", "linuxfoundation/existing",
                                "linuxfoundation/later", "linuxfoundation/pilot"], out
    assert not (tmp / "writes").exists()
    env["REVIEW_AGENT"] = "linux-foundation~other"
    out = subprocess.run(["bash", str(script)], env=env, check=True,
                         capture_output=True, text=True).stdout
    assert "linuxfoundation/other" in out.splitlines(), out
    assert subprocess.run(["bash", str(script), "--apply"], env=env,
                          capture_output=True).returncode == 2
    # A failed read of the second page stops every script that sources
    # scripts/lib/triggers.sh, instead of acting on the first page alone.
    env["GUILD_FAIL"] = "1"
    for name, args in [("onboarded-repos.sh", []), ("sweep-trigger.sh", ["--apply"]),
                       ("onboard-repo.sh", ["example"]), ("re-review-trigger.sh", ["--apply"])]:
        run = subprocess.run(["bash", str(script.with_name(name)), *args], env=env,
                             capture_output=True, text=True)
        assert run.returncode != 0 and run.stdout == "", (name, run)
    assert not (tmp / "writes").exists()
print("PASS: lists active synchronize repositories across every page, read-only")
print("PASS: a failed trigger read stops every script that lists triggers")
