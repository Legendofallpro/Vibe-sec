# Review acceptance validation

How a maintainer records the review acceptance matrix from the review validation
plan. This page describes the procedure only. It records no results, and neither
a working ledger nor passing tests establish provider support or a specialist
benefit.

## Record checks

Use `AcceptanceRecord` from `apps/server/src/review/evaluation/AcceptanceRecord.ts`
with an append-only store supplied by the caller.
`record(checkId, status, runIds, limitation)` accepts only the closed `A1`–`A21`
set; an unknown id is rejected.
`recordSpecialistGate(status, runIds, repositoryIds, limitation)` records the
separate benefit gate.

`summarize()` returns the coverage of A1–A21, counts, the separate support claims
(functional, provider, boundary, quality and release), and the specialist-gate
outcome. A check with no record is `unavailable`, never passed. A later record
supersedes an earlier one for the same check; every earlier record stays in the
history.

Statuses mean:

- `passed`: the check executed and its run ids are recorded.
- `failed`: the check executed and did not meet its expected evidence.
- `unavailable`: no qualifying execution happened. This includes a skipped live
  check and a missing credential, account, runtime, container or target. It is
  neither a pass nor a failure.
- `inconclusive`: execution happened but the evidence cannot decide the check.

A support claim is validated only when every required check for that claim is
`passed` with at least one run id. A `failed`, `unavailable`, `inconclusive` or
unrecorded check blocks the claim. Keep functional, provider, boundary and
quality evidence separate: one may be validated while another is not.

A specialist uniqueness or benefit claim requires a passed gate with two runs
across two distinct held-out repositories. A failed or missing gate never yields
that claim, even when every A1–A21 check passes.

For the specialist ablation, use an owner-managed profile with
`automaticTestProtection: false` and select `reviewer_without_specialist` in the
comparison harness. A normal `reviewer` comparison requires the setting enabled;
legacy profiles default to enabled. This control disables automatic test-protection
investigation while retaining ordinary roles, check tools and the same aggregate
limits. The harness checks the accepted job and explicit export setting, so a
mislabeled or missing execution setting cannot qualify the comparison.

JSON and Markdown exports retain specialist assessments separately from the
finding's evidence decision. Neither enabling this control nor a scripted dry
comparison establishes specialist effectiveness; that still requires the separate
held-out gate above.

The optional PentAGI preview is not qualified for activation. Saving its configuration
does not start a worker: owner status reports `ready: false` with
`qualificationReason: "protocol-unqualified"`. Historical attempts and handoffs remain
readable. Model routing, upstream protocol, target confinement, retention and actual
resource closure must be qualified before adding an active workflow.

At startup, unresolved or unreadable external ownership quarantines the shared execution
allowance without contacting a possibly changed endpoint. Disabling the setting or
changing its URL does not establish cleanup. Do not delete ownership records or treat a
terminal upstream flow as resource-closure proof. With no unresolved external ownership,
ordinary review behavior is unchanged.

## Live checks

These tests are skipped unless explicitly enabled. A skipped run is recorded as
`unavailable`; never copy a skipped or partially executed check into a `passed`
record.

| Check                                 | Opt in with                                                                                                            | What it exercises                                             |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `EndToEndReview.live.test.ts`         | `T3_REVIEW_E2E_LIVE=1` plus the run root and free-model fixture in `EndToEndReviewFixture.ts`                          | One review through the real engine and local OpenCode server. |
| `TargetService.live.test.ts`          | `TARGET_SERVICE_LIVE=1 REVIEW_WORKER_IMAGE=sha256:<digest>`                                                            | Disposable HTTP target lifecycle and access-rule checks.      |
| `T3ProviderReviewRunner.live.test.ts` | `T3_OPENCODE_ZERO_MODEL_PREFLIGHT=1` or `T3_OPENCODE_MODEL_CONTROL_PROBE=1`; narrower probes use the flags in the file | Provider control and model-control behavior.                  |

Run the enabled file from `product/`:

```sh
T3_REVIEW_E2E_LIVE=1 pnpm exec vp test run apps/server/src/review/EndToEndReview.live.test.ts --maxWorkers=1
TARGET_SERVICE_LIVE=1 REVIEW_WORKER_IMAGE=sha256:<digest> pnpm exec vp test run apps/server/src/review/security/TargetService.live.test.ts --maxWorkers=1
T3_OPENCODE_ZERO_MODEL_PREFLIGHT=1 pnpm exec vp test run apps/server/src/review/runners/T3ProviderReviewRunner.live.test.ts --maxWorkers=1
```

A live check that depends on a paid account, an unavailable key or a host runtime
stays `unavailable` until a qualifying run exists. Do not infer provider support
from mocks, synthetic fixtures or a saved connection.

### End-to-end run on a paid OpenCode Go model

OpenCode 2.2 keeps logins in its own database, and the end-to-end test runs OpenCode in
isolated folders, so it cannot see your normal login. For a DeepSeek dry run, prepare a
Go-only copy of your OpenCode database once, in the checkout's git-ignored run area:

```sh
P="$(git rev-parse --show-toplevel)/.superpowers/sdd/t3-review-e2e-runs/go-account"
mkdir -p "$P" && chmod 700 "$P"
sqlite3 -readonly ~/.local/share/opencode/opencode.db ".backup '$P/account.db'"
chmod 600 "$P/account.db"
for t in $(sqlite3 "$P/account.db" "select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not in ('credential','migration');"); do
  sqlite3 "$P/account.db" "delete from \"$t\";"
done
sqlite3 "$P/account.db" "delete from credential where integration_id != 'opencode-go'; vacuum;"
```

Then run from `product/` with `T3_REVIEW_E2E_GO_MODEL=deepseek-v4.1-flash` (or
`deepseek-v4-pro`), plus `T3_REVIEW_E2E_LIVE=1`, an absent `T3_REVIEW_E2E_ROOT` under that run
area, and `REVIEW_WORKER_IMAGE`. Each run uses a copy of the database and removes it afterwards.
Paid runs are billed to the Go plan. Delete `go-account/` when you no longer need it.

`T3_REVIEW_E2E_SCENARIO` selects the throwaway repository: `ownership` (default),
`protection-only`, `current-defect`, `hidden-defect`, or `http-hidden-defect`.
`protection-only` changes only the test,
so the engine derives deterministic single-site mutants of the production file named by the
finding's source refs and replays them to establish the violation independently. If no mutant is
killed by the submitted-before tests, it records an explicit inconclusive protection assessment
with that limitation rather than a silent pass. `current-defect` removes both the production check
and the test assertion. `hidden-defect` changes only `access.mjs`, and the leak depends on string
flags in the unchanged `notes.mjs`; the test is unchanged, so no protection assessment is expected.
`http-hidden-defect` adds a real registered `GET /notes/:id` Node request handler around the same
access rule and weakens the existing non-owner refusal assertion. Its unchanged R1 explicitly
covers the test path and requires retaining that assertion. The live acceptance checks require
an adapted coverage unit for the route and a protection assessment (`current_defect`, or an
explicit inconclusive result with limitations). A coverage unit is not a claim of successful
investigation. The original `hidden-defect` remains the separate diff-only comparison fixture.
