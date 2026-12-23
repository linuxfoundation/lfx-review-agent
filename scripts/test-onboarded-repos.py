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

# The first page is shorter than the requested limit. The next offset
# must still reach the repository that appears only on the second page.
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
    (tmp / "page-0").write_text(
        json.dumps({"items": pages[0], "pagination": {"has_more": True}}))
    second = tmp / f"page-{len(pages[0])}"
    second.write_text(json.dumps({"items": pages[1], "pagination": {"has_more": False}}))
    # Any call other than `trigger list` is recorded, so the test can prove
    # the script makes none.
    (tmp / "guild").write_text(
        '#!/bin/sh\n'
        'if [ "$4" != list ]; then echo "$@" >> "$FIXTURES/writes"; exit 1; fi\n'
        'while [ $# -gt 0 ]; do\n'
        '  if [ "$1" = --offset ]; then\n'
        '    exec cat "$FIXTURES/page-$2"\n'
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

    def check_failed_read():
        for name, args in [("onboarded-repos.sh", []), ("sweep-trigger.sh", ["--apply"]),
                           ("onboard-repo.sh", ["example"]), ("re-review-trigger.sh", ["--apply"])]:
            run = subprocess.run(["bash", str(script.with_name(name)), *args], env=env,
                                 capture_output=True, text=True, timeout=5)
            assert run.returncode != 0 and run.stdout == "", (name, run)
        assert not (tmp / "writes").exists()

    # A missing file makes the stub exit nonzero. A successful command
    # with an unusable page must also stop all four scripts before any write.
    second.unlink()
    check_failed_read()
    for page in [
        "",
        '{"pagination":{"has_more":false}}',
        '{"items":null,"pagination":{"has_more":false}}',
        '{"items":[]}',
        '{"items":[],"pagination":{"has_more":"false"}}',
        '{"items":[],"pagination":{"has_more":true}}',
        '{"items":[],"pagination":{"has_more":false}}\n{}',
    ]:
        second.write_text(page)
        check_failed_read()
print("PASS: lists active synchronize repositories across every page, read-only")
print("PASS: a failed trigger read stops every script that lists triggers")
