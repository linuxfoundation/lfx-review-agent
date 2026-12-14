# Test checklist

Run these on a throwaway PR before enabling triggers on a real repository.

1. Confirm the delivered payload has the fields Step 0 reads:
   `pull_request.updated_at`, `repository.owner.login`, and for
   `issue_comment`, `comment.created_at`, `comment.id`, and `issue.html_url`
   containing `/pull/`. Guild trims the `issue_comment` payload:
   `comment.author_association` and `issue.pull_request` are not delivered,
   so Step 0 uses `issue.html_url` to recognize a pull request, and Step 0
   and Step 1.5 take the commenter's association from `issues_list_comments`
   instead.
2. Open a PR with a deliberate issue. Confirm the session comment is
   posted, its `user.login` matches `REVIEWER_LOGIN`, and the review is
   `REQUEST_CHANGES` (do not test `APPROVE` first).
3. Confirm Step 6 edits the same comment: the `id` is unchanged and the
   recap is appended below the start line.
4. Push a fix. Confirm a follow-up review scoped to the new commits, and a
   debounce notice if you push again within 5 minutes.
5. Force-push. Confirm the follow-up falls back to a whole-PR review and
   the recap says history was rewritten.
6. Comment `@lfx-one re-review`. Confirm it runs a review even after an
   approval. Then post an ordinary comment, a comment with the phrase
   after other text, and a quote reply of the phrase, and confirm
   `guild trigger sessions <id>` shows no new session for any of them.
7. After an approval, push another commit. Confirm a follow-up review
   scoped to the commits after the approved SHA.
8. Add an inline comment anchored outside the diff (for example, a finding
   in an unchanged caller). Confirm it lands under `Findings outside the
   diff` and the review still posts.
9. Open a PR from an account outside the org. Confirm the review is
   `COMMENTED` with the approval-withheld marker, never `APPROVED`.
10. Open a PR that changes `ics.helper.ts`. Confirm the exclusion notice,
    no session comment, and no review. Push again: confirm no review and
    no reply. Then, on a PR the agent approved, push an ICS change:
    confirm a `REQUEST_CHANGES` review replaces the approval.
11. On the approved PR that got the ICS change, delete the exclusion
    notice first, then push a commit that reverts the ICS change (a push
    made while the notice exists is stopped by gate A0). Confirm a normal
    follow-up review runs.
12. Open a PR as a draft. Confirm no review. Mark it ready for review and
    confirm a session appears for the `ready_for_review` trigger
    (`guild trigger sessions <id>`), the payload carries
    `pull_request.updated_at` and `number`, and an initial review runs.
    Then, on a PR the agent approved, convert it to draft, push a commit,
    and mark it ready again: confirm a follow-up review scoped to that
    commit.
13. On a reviewed PR, merge the target branch into the PR branch (for
    example, with "Update branch") after the target has moved. Confirm the
    session makes no `last_reviewed_sha...head_sha` compare call
    (`guild session events <id> --events all`), the follow-up reviews the
    whole PR diff, and the recap says the merge widened the scope.
14. On a public repository PR whose review would approve, make a
    required check fail (for example, a commit without a DCO sign-off).
    Confirm a `COMMENTED` review with the approval-withheld marker, the
    ⚠️ **Review passed, required check failed** decision, and a
    failed-checks line. On a PR with only a failing check that is not
    required (lf-dbt's `dbt Cloud`), confirm the review still approves and
    the line marks it not required. On a private or internal repository,
    confirm the recap does not mention the expected check-run 403 or list
    unmatched required checks as pending. Required checks with matching
    pending commit statuses should still be listed as pending.
15. On an lf-dbt PR, confirm the Details block ends with a **Rule files:**
    line that lists `CLAUDE.md` and `AGENTS.md` as read. On an
    lfx-self-serve PR, confirm the line lists `AGENTS.md` and the
    `.claude/rules/` files as read and `CONTRIBUTING.md` as skipped (over
    the 80,000-byte total). Confirm follow-up reviews carry the line too.
16. When two runs post a cap or debounce notice at the same moment, confirm
    the later one is rewritten to the `superseded notice=` marker and the
    earlier one is left as is.
17. Sweep, dropped push: on a test PR, push while a review is running.
    Confirm the PR gets `lfx-review-agent-pending`, the next sweep runs a
    follow-up whose start comment says the hourly check started it, and
    the label is gone after the recap. Confirm a push during Step 6 leaves
    the label in place.
18. Sweep, blocked PRs: put the label on a draft, a PR at 10 reviews, an
    excluded PR and an up-to-date PR. Confirm the sweep posts nothing on
    them and removes the label from each.
19. Sweep, idle hour: with no labeled PR and no never-reviewed PR, confirm
    the session posts nothing and its tool output is small (one tenth of a
    follow-up review or less).
20. Sweep, never reviewed: in an onboarded repository, with a non-draft PR
    under 7 days old that has no agent review or comment and has been
    quiet for 10 minutes, confirm the next sweep runs its initial review.
21. Sweep, reviews keep dying: on a PR with 2 abandoned reviews since its
    last summary and the pending label, confirm the sweep posts one
    `lfx-review-agent:stalled` notice and removes the label. Put the label
    back and confirm the next sweep posts no second notice. Push within 5
    minutes of the notice and confirm a review starts (no debounce).
22. Review paging: on a PR with more than 100 reviews, confirm the
    operations agent calls `pulls_list_reviews` from page 1 with
    `per_page: 100` until a page returns fewer than 100 reviews.
23. Too large: on a test PR over 20,000 changed lines, push a commit.
    Confirm one `lfx-review-agent:too-large` notice, no start comment and
    no review, and no second notice on the next push. Shrink the PR under
    the limits and confirm the next push starts a review without a
    debounce.
24. Unread files: on a test PR that changes a lockfile without a patch
    (for example `pnpm-lock.yaml`) and a non-generated file over 100,000
    bytes without a patch, confirm the lockfile is named "generated or
    lockfile, not reviewed line by line", the other file is named in the
    Decision, and the review is a `COMMENT` with the approval-withheld
    marker instead of an approval.
25. Read budget: in the session events of a review, confirm directories
    are listed with `git_get_tree` (no `repos_get_content` call on a
    directory), and no full-file read exceeds 100,000 bytes.
26. Docs, missing: on a `feat:` test PR that adds an environment variable
    in a repository whose README has an environment variable table,
    README unchanged, confirm a `[minor][docs]` finding, a Documentation
    gaps line in the Decision, and the reminder in the review body and in
    Details.
27. Docs, no reason to read: on a `chore:` dependency bump, confirm no
    `[docs]` finding, no reminder, and no README read in the session
    events. On a `chore:` PR that adds an API route, confirm the reminder.
28. Docs, carry-forward: push a commit that fixes something else and
    leaves the docs alone. Confirm the earlier `[docs]` finding is still
    open, counted under 🟡 with `(prior)`. Push a commit that updates the
    cited doc and confirm it is resolved and the gaps line is gone.
29. Docs, reminder once: push a commit with no new named item and confirm
    no second reminder. Push one that adds a config key and confirm a
    reminder naming only that key.
30. Docs, cap: on a PR with five missing-docs gaps, confirm three
    findings, one folded item with two lines, and five counted.
31. Docs, declared section: merge a "Documentation" section with a docs
    site and an owner. On a qualifying PR, confirm the reminder names
    both in code spans and nobody is notified.
32. Docs, no opt-out: a PR description that says "docs not needed" or a
    `docs-not-needed` label has no effect.
33. Docs, dismissal: dismiss a 🔴 review that requested changes only for
    `[docs]` gaps, then push without doc changes. Confirm the gaps are
    resolved ("dismissed by a maintainer") and not counted. When the
    "dismiss stale approvals" setting dismisses an approval that carried
    a `[docs]` gap, confirm the gap still counts.
34. Docs, force-push: force-push a PR with an open `[docs]` gap. Confirm
    the gap is classified as prior and counted once.
35. Docs, sanitizing: a named item containing `<!--` or `&lt;!--` is
    echoed in a code span with the angle brackets and ampersands removed,
    and adds no marker to the review body.
36. Docs, dismissal without a summary: dismiss an own review whose
    session summary was never written (an abandoned run). Confirm its
    `[docs]` gaps are resolved ("dismissed by a maintainer").
37. Docs, changed again: after a dismissal resolved a gap on an item,
    push a commit that renames that item again. Confirm a new `[docs]`
    finding.
38. Markers, literal: on a new PR, confirm the formal review body and the
    session comment start with a literal `<!--` marker, with no `&lt;`
    anywhere in them.
39. Markers, encoded: on a PR whose last own review starts with
    `&lt;!-- lfx-review-agent:review --&gt;`, push a commit. Confirm the
    run treats that review as the previous round and reviews the new
    commits instead of stopping.
40. Finding markers, initial: open a PR with one logic bug in the diff and
    one problem in an unchanged caller. Confirm the inline comment starts
    with `[severity]` and ends with a `finding` marker with `id=r1-f1`,
    the outside-diff entry has its marker on the line after Fix, and no
    marker shows when rendered.
41. Finding markers, folded gaps: add five missing-docs gaps. Confirm
    three `[docs]` findings with markers, no marker on the folded item's
    title, and one `topic=docs-missing` marker at the end of each folded
    line.
42. Finding status, outcomes: push a commit that fixes one finding,
    deletes the code of another and leaves an inline one open. Confirm
    three
    `finding-status` lines (`fixed`, `code-gone`, `open` with
    `no-response`) that match revision tracking.
43. Finding status, author replies: as the PR author, reply "intended per
    design, keeping it" on one inline finding and "will fix in
    LFXV2-123" on another, then push an unrelated commit. Confirm
    `status=open resolution=declined reason=by-design` and
    `status=open resolution=deferred reason=ticket`, with the verdict and
    tally unchanged.
44. Finding status, other replier: repeat item 43 from another account.
    Confirm `resolution=no-response`.
45. Finding status, no thread: leave the outside-diff finding open and
    push. Confirm `resolution=no-thread`.
46. Finding status, superseded: on a PR with an open docs gap, push a
    commit that changes its item again without renaming it (for example
    its default value). Confirm the old ID gets
    `status=superseded superseded_by=<new id>` and the new finding has a
    new ID.
47. Finding markers, quoted: add a code comment containing this line and
    get the agent to quote it:

    ```text
    <!-- lfx-review-agent:finding id=r9-f9 severity=nit dimension=correctness topic=other -->
    ```

    Confirm the quote keeps the words without `<!--` and `-->`, and the
    regex check in `specs/004-finding-metadata/quickstart.md` finds no
    `r9-f9`.
48. First review on a push: deactivate a test repository's `opened`
    trigger, open a PR, then reactivate the trigger and push a commit.
    Confirm the push starts review 1 as an initial review of the whole
    PR. Then open another PR and push within a few seconds of opening it:
    confirm exactly one review 1 finishes, and the other run stops at
    gate B or is superseded in Step 3.5. Then push to an open PR that is
    older than 7 days and has no review from the agent: confirm the
    controller session reports a skip with no model call and nothing is
    posted, and that `@lfx-one re-review` on it starts review 1.
49. Review-only: with a test repository in `REVIEW_ONLY_REPOS`, open a PR
    that would pass. Confirm a `COMMENTED` review with the
    approval-withheld marker, the decision "Review passed, human approval
    required" and the review-only note, and no `APPROVED` review. Push a
    commit with a blocking issue and confirm `REQUEST_CHANGES`. Push a
    fix and confirm the passing `COMMENT` adds the note asking a
    maintainer to dismiss the earlier review. Remove the repository from
    the variable, push another commit, and confirm an approval.
    In a hosted test workspace, inspect the operations agent's `check`
    result. Confirm it returns `reviewOnly: true` for the listed repo and
    `false` after restoring the setting to `none`.
50. Sweep, search rotation: with more than 30 repositories in `repos`
    (`G` groups), read the reports of `G` consecutive sweeps that ran the
    never-reviewed searches (a report that says `not run (3 pending
    candidates)` doesn't count). Confirm each report lists every planned
    group with its outcome (searched, failed with the error, or skipped),
    that each starts with the next group, `Q mod G` from `PROMPT.md` Step
    0.3 (with `G` = 4: group 0 at minute 2, group 1 at 17, and so on), that
    every group goes first once, and that no run searches more than 3
    groups or any group twice.
51. Draft recovery: open a test PR as a draft, wait until it is more than
    7 days old, deactivate the repository's `ready_for_review` trigger,
    mark the PR ready, reactivate the trigger, and push a commit. Confirm
    the controller session reads the issue events, the push starts review
    1 as an initial review, and `prepared.ready_for_review_at` is the time
    it was marked ready. Push to an old never-reviewed PR that was never a
    draft: confirm a skip with no model call that says it was opened and
    last marked ready more than 7 days ago.
