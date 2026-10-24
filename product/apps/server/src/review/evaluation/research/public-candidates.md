# Public lost-protection candidates (research only)

Goal: a public Node.js/TypeScript incident where one change both introduced a defect and weakened
the test that would have caught it. A qualified public case would close the project's largest
stated validation risk. This file records candidates and the searches behind them. Nothing here is
an evaluation case, and no third-party code is copied.

Status on 2026-10-24: **no qualifying candidate found.** No entry is `proposed`.

## Candidates examined

### Prettier #19838 → #20083 (rejected: test edit did not remove the relevant protection)

- Introducing change: <https://github.com/prettier/prettier/pull/19838>, merged 2026-08-15, which
  changes Markdown Liquid parsing and printing.
- Reported regression: <https://github.com/prettier/prettier/issues/20083> (v3.9.7). Liquid
  `{{ … }}` objects began breaking paragraphs, adding a blank line.
- Later fix, kept separate: <https://github.com/prettier/prettier/pull/20087> (v3.9.8, merged
  2026-09-17). It adds `issue-20083.md` snapshot entries and does not restore existing entries.
- Test edits in #19838: existing snapshot output in
  `tests/format/markdown/liquid/__snapshots__/format.test.js.snap` changed. A `{% endif %}`
  moved to its own line, `{% css %} {% js %}` tags were split, and there were whitespace-only
  changes inside multiline blocks.
- Why it fails the criteria:
  - None of the changed snapshot entries checked the behavior that regressed, which was a
    `{{ … }}` object inside a paragraph.
  - The regressed behavior was simply untested, so the test edit did not hide the defect.
  - This is a defect introduced alongside test edits. It is not lost protection.
- Licence: MIT.
- What qualification would still need, if reconsidered as an _ordinary_ public case:
  - the exact merge SHA of #19838 and its parent;
  - a requirement available at the base revision (the documented Markdown/Liquid behavior,
    linked);
  - a container replay of a witness built from the #20083 input against base and head.

## Searches run (2026-10-24)

General web search, standard and extended modes:

| Query (abridged)                                                                   | Result                                                                                                                                 |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| regression commit "updated the test" to match broken behavior, npm postmortem      | Generic tooling and process pages; Collision-IQ PR #81 (source regressions fixed, stale tests updated, no hidden defect)               |
| "test was changed" / "test was modified" in the same commit as the bug, JavaScript | Tooling projects about regression proofs; no incident                                                                                  |
| Prettier "snapshot" "accidentally" updated regression                              | Led to the Prettier candidate above                                                                                                    |
| "updated the snapshot" regression, wrong output introduced                         | Jest documentation and issues about snapshot updating, no incident                                                                     |
| "test was updated/adjusted to match" bug, "in the same PR"                         | nodejs/node PR #6680 (doctool test signature change) and others; none hid a defect                                                     |
| bug-introducing commit modified/weakened test, empirical study, npm                | SZZ and bug-introducing-change studies; none publishes JS cases where the test was weakened                                            |
| npm security advisory, authorization bypass regression, tests modified             | Advisory-tracking repositories; no advisory whose introducing commit weakened a test                                                   |
| revert, test change "masked" regression, JavaScript PR                             | Algolia api-clients-automation #7182 (fix plus test; the test catches the bug when the fix is reverted, so it is the opposite pattern) |
| Jest snapshot updated "should not have been"                                       | Jest issues about snapshot mechanics only                                                                                              |

## Why this is hard to find by search

- Incident reports describe the defect and the fix. They rarely say that the introducing change
  also edited a test, and search engines do not index diffs.
- Snapshot-heavy projects (formatters, compilers) are the most likely source. There, "update the
  snapshot" commits can accept wrong output, but the defect and the snapshot edit are often in
  different entries.

## Suggested next approaches (need owner approval; possibly large effort)

1. **Mine fix commits.** Use the GitHub code or commit search API: find fix PRs in popular JS/TS
   repositories whose diff restores a test line removed by the commit it names as the cause
   (`git log -S` on the restored assertion). This needs authenticated API access and rate-limit
   budget.
2. **Datasets.** BugsJS and the "Fix that Fix Commit" JavaScript dataset link bug-fixing commits.
   Apply SZZ to find each bug-introducing commit and check whether it also deleted or weakened an
   assertion that the fix restores.
3. **Snapshot projects.** In Prettier, Babel and ESLint, look for fix PRs that _revert_ a snapshot
   hunk added by the introducing PR. This is the closest analogue to a weakened test.
