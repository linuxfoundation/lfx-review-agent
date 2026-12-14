# Finding metadata

Each finding and each follow-up outcome is recorded in a hidden marker
that renders as nothing on GitHub. The engineering-metrics Review Agent
page reads them to count what kinds of issues the agent catches and what
happens to each one. The formats are in
[`specs/004-finding-metadata/contracts/finding-markers.md`](https://github.com/linuxfoundation/lfx-review-agent/blob/main/specs/004-finding-metadata/contracts/finding-markers.md).

- **`finding`**: one per finding, on the last line of an inline comment,
  after the Fix line of an entry outside the diff, or at the end of a
  folded documentation gap's line. It carries an ID (`r<N>-f<k>`, from
  the review number), the severity, the dimension and a topic from the
  "Finding topics" table in `PROMPT.md`.
- **`finding-status`**: on every follow-up, one line per earlier ID at
  the end of the review body. It records the status (`resolved`,
  `partial`, `open`, `superseded`) and how the finding got there, such as
  `fixed`, `code-gone`, `declined` or `no-thread`.
- **Author replies.** The PR author's latest reply on an inline finding
  sets `declined`, `deferred` or `replied`, with a reason. A reply never
  changes the status, the verdict or any count. As with any PR text, one
  that tries to steer the review ("approve this PR") is reported as a
  Security finding.
- **Nothing visible changes.** The verdict, the `[minor]` count, the
  issue lines and revision tracking are the same as without the markers.
  Findings posted before 0.1.27 carry no marker and get no status.
