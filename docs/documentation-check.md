# Documentation check

The Documentation dimension checks a PR's docs as well as its code.

- **What it decides.** From the diff, not the title or labels, whether
  the PR adds a feature, fixes or changes behavior, or changes nothing a
  user relies on, and which named items it adds, renames, removes or
  changes: flags, environment variables, config keys, routes, endpoints,
  UI text, defaults, CLI options.
- **Misaligned docs**, on every PR: a doc the agent read that still names
  something the PR renamed or removed, or a doc the PR changes that
  disagrees with the PR's code. The finding cites both places.
- **Missing docs**, only on a PR that changes behavior: no doc covers the
  change, in the knowledge base (README, CHANGELOG, `docs/`, ADRs), user
  docs, help text and i18n strings, or reference material (OpenAPI, Helm
  values docs, CLI help). At most 3 get their own comment; the rest fold
  into one item, each gap on its own line.
- **Severity.** Both kinds are `[minor][docs]`. More than 2 `[minor]`
  findings request changes, as for any other dimension.
- **Carry-forward.** On a follow-up, an earlier `[docs]` finding that is
  still open keeps counting as a `[minor]` until the PR fixes it. The
  agent checks this from the PR's file list and patches, with no extra
  reads.
- **No opt-out.** Labels, checkboxes and PR text that say docs are not
  needed have no effect. When docs really are not needed, a maintainer
  dismisses the agent's review that requested changes: its `[docs]`
  findings are then resolved and stop counting. Approving the PR does not
  clear the agent's review.
- **Summary.** The Decision section names the gaps in a "Documentation
  gaps" line, and says when they are what blocks approval.
- **Reminder.** When a PR changes behavior, the review body has a
  Documentation section that names the changed behaviors and asks the
  author to check docs the agent can't read, such as product pages and
  docs sites. It is not a finding. A follow-up repeats it only for newly
  changed behaviors. The section carries the
  `<!-- lfx-review-agent:docs-reminder -->` marker.
- **Reads.** The agent reads only the root README and declared doc files,
  at the target branch, within the read budget, and only when the diff
  gives a reason. A dependency bump reads no docs. Other doc locations
  are checked from directory listings, for existence only.

## Declaring a repository's docs

A repository can tell the agent where its docs live with a section in a
rule file the agent already reads: the root or a top-level directory's
`CLAUDE.md` or `AGENTS.md`, or a file in `.claude/rules/`.

```markdown
## Documentation

- In-repo: `docs/`, `charts/app/README.md`, `src/assets/i18n/`
- Docs site: https://docs.example.org/app (owner: docs-team)
- Product page: https://www.example.org/products/app (owner: product-marketing)
```

- The heading is `Documentation`, at any level. Only bullets that start
  with `In-repo:`, `Docs site:` or `Product page:` are read.
- `In-repo:` takes comma-separated paths from the repository root; a path
  ending in `/` is a directory. At most 10 paths are used.
- `Docs site:` and `Product page:` take one URL each, with an optional
  owner. At most 5 sites in total are used. The reminder names them and
  their owners in code spans, so GitHub sends no notification. The agent
  never fetches them.
- The section is read from the target branch, so a PR that adds or edits
  it is judged by the version already merged. It can't relax any rule or
  turn the check off.
