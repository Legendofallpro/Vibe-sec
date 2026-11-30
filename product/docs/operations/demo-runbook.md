# Review demo runbook

Prepare and run the review demo in a live Vibe-sec environment. Work from
`product/` unless a step says otherwise. The presenter opens a fixture
repository generated from this checkout's scenario data, then starts a detailed
committed review with a local OpenCode Go DeepSeek model. Use an environment
where you have owner access; review setup mutations require it.

The demo is not a feature tour. It shows one difference in outcome: a finding
the reviewer proved with a check, plus the test that would have caught it.

## The claim

> Vibe-sec turns a reviewer's suspicion into an executed reproduction and hands
> you the missing test.

When a review reproduces a finding, the detailed review page and the JSON and
Markdown exports carry the exact test the reviewer ran, both recorded outcomes,
the command and runtime, the masked test source, and **Copy test source**. A
plain prompted review has only claims.

## What not to claim

- **Detection superiority.** The recorded counts measure different outcomes,
  identified versus proved, over different denominators. Plain review identified
  the planted defect in most of its runs. Do not present either set as a
  detection comparison.
- **Percentages or rates beyond the recorded counts.** Quote the counts with
  their denominators. Do not derive a rate, an average, a confidence interval,
  or a total that the recording did not produce.
- **PentAGI support.** The preview is not qualified for activation and is
  unavailable for this demo. Saving its configuration starts no worker; owner
  status reports `ready: false` with
  `qualificationReason: "protocol-unqualified"`. See
  [Review acceptance validation](review-validation.md).
- **A benchmark or a security certificate.** These are development
  measurements, not a controlled benchmark. Evidence labels describe the
  recorded evidence for one finding; they do not certify the repository.

## Recorded measurements

Five scenarios (`role-substring`, `hidden-defect`, `heldout-a`, `heldout-b`,
`heldout-c`) were measured end to end with OpenCode Go DeepSeek V4.1 Flash,
scoring only the `adapted` security method.

- A plain DeepSeek V4.1 Flash review ran 15 times, 3 per scenario. It identified
  the planted defect in 14 of 15 runs, executed no check (0 executed evidence),
  and produced 40 unverified extra claims. Each run took under a minute.
- Vibe-sec with the adapted method, engine `8c0441f42`, ran 10 times, 2 per
  scenario. An executed check proved the defect in 9 of 10 runs, and the runs
  produced 2 unverified extra claims in total.
- Vibe-sec with the adapted method, engine `42b00adf2`, ran 15 times, 3 per
  scenario. An executed check proved the defect in 11 of 15 runs, and 13 of 15
  runs finished every review step with only coverage gaps disclosed. The runs
  produced 3 unverified extra claims in total.
- Vibe-sec reviews took roughly 3 to 15 minutes each, most 5 to 10 (measured before the detailed cap rose to 20 minutes).

`role-substring` was designed after observing the plain review, so it is an
illustration of the reproduction path, not evidence of a difference.
`heldout-a`, `heldout-b` and `heldout-c` were written independently and measured
without tuning on their results.

These are development measurements on small synthetic repositories, not a
benchmark. The scorecards are local outputs outside the repository:
`output/scorecard-20261119e/` and `output/scorecard-20261120a/`.

The plain and Vibe-sec sets measure different outcomes, identified versus proved,
over different denominators, so they are not a comparison of detection rates.

## Pre-demo checklist

- [ ] OpenCode `2.2.6` is installed on the environment's machine.
      `opencode --version` prints `opencode v2.2.6`. The end-to-end fixture and
      live test pin this version.
- [ ] The live model check passes the day before and the morning of the demo:
      `echo "Reply with the single word OK." | opencode run --standalone -m opencode-go/deepseek-v4.1-flash`.
      If it fails with `This API key has expired`, every live call will fail.
      Renew with a new key from the OpenCode console, run `opencode auth login`,
      then `zsh demo-stage/refresh-go-account.sh` to refresh the end-to-end
      test's Go-only copy.
- [ ] Docker is running. The worker image is built and its `sha256:<digest>` is
      recorded.
- [ ] The server starts with both manifests:
      `T3CODE_REVIEW_QUALIFICATION_MANIFEST` for the exact runtime, model and all
      four roles, and `T3CODE_REVIEW_PREPARATION_MANIFEST` for the Gitleaks
      preparation. Both are read once at startup, so restart after any change.
- [ ] The fixture repositories are generated and the demo repository is
      registered. Its repository ID and base and head commits are written down.
- [ ] The demo profile is saved with **Adapted · security coverage**, the exact
      model, the four roles and the detailed limits. Its profile ID and version
      are written down.
- [ ] A backup adapted run exists on `playground` (`audience/any-authenticated`)
      or `hidden-defect`, created once with the on-stage flow and finished as
      `State: completed` (pre-recorded playground fallback:
      `/reviews/39c3fb55-ee1a-4d6c-8556-553f448338ca?environmentId=43838090-2619-4a2c-8364-24f3c0ba79ad`,
      repository `repository-cb111b1b-3b47-4710-9181-c20b5feb3ce6`, profile
      `demo-deepseek-adapted` version `1`, base ref
      `a1b988352399a1e3281950db4dfc66631651376b`, submitted ref
      `b86b30b53d607c3ec0936fa591e5e0dfd27413f2`, source `requirements`). Keep
      its review URL (`/reviews/<review-id>?environmentId=<environment-id>`) and
      its Markdown export. If the live run fails, open that URL and say it is a
      recorded earlier run.
- [ ] A plain recording exists for the same fixture and commits (either via
      **Compare with plain AI review → Run plain review** on the review page,
      persisted under `.t3/userdata/review-plain-baselines/<review-id>.json`, or
      via `demo-plain-review.ts`), so the plain side can be shown without a live
      call.
- [ ] The app or server is restarted immediately before the demo. A review whose
      remote stop was never confirmed keeps its capacity reserved until restart.
- [ ] After pairing each browser, open Settings → Review setup → Grant current
      review session and grant read, create and evidence for the demo
      repositories. Access is per session: a newly paired browser sees an empty
      review history and gets "not authorized" on existing reviews until granted.
      To add the presenter's browser, see
      [Pair a second browser](#pair-a-second-browser).

## Setup

### Start the stage app

From the outer project folder, start the frozen stage checkout:

```sh
zsh demo-stage/start.sh
```

It reads the manifests from `~/.vibe-sec/qualification.json` and
`~/.vibe-sec/preparation/manifest.json`.

Add `--check` to run the checks without starting the server. The script runs
`.worktrees/vibe-sec-stage` against the integration checkout's review data and
never reinstalls packages. It checks packages, Node 24, OpenCode `2.2.6`, both
manifests, Docker (and starts it), the worker image digest, port 6153 and
network access, then prints the owner pairing URL. Run only one server at a
time.

### Runtime, manifests and worker image

Review through an Existing T3 provider requires exact runtime, model and role
qualification. `T3CODE_REVIEW_QUALIFICATION_MANIFEST` names the readonly
manifest from [Review qualification](review-qualification.md), and
`T3CODE_REVIEW_PREPARATION_MANIFEST` the Gitleaks manifest from
[Review input preparation](review-preparation.md). Both registries read their
file once at startup; a changed manifest needs a restart.

The OpenCode Go sign-in lives in the OpenCode installation on the environment's
machine (`opencode auth login`, then choose OpenCode Go). The demo model is
`opencode-go/deepseek-v4.1-flash`; `opencode-go/deepseek-v4-pro` is the
fallback. Saving a connection alone does not enable execution.

Build the worker image and record its ID:

```sh
docker build \
  -f apps/server/src/review/worker/images/node24.Dockerfile \
  -t vibe-sec-review-worker \
  apps/server/src/review/worker/images
docker image inspect --format '{{.Id}}' vibe-sec-review-worker
```

The value is the `sha256:<digest>` used for the immutable execution image.

### Create the fixture repositories

Choose an output directory that does not exist or is empty, outside the
checkout:

```sh
node apps/server/scripts/create-demo-fixtures.ts --out /tmp/vibe-sec-demo --scenario all
```

Use `--scenario hidden-defect` (or another single scenario) to generate only
what the stage needs. The choices are `ownership`, `protection-only`,
`current-defect`, `hidden-defect`, `http-hidden-defect`, `role-substring`,
`playground`, `heldout-a`, `heldout-b`, `heldout-c`, and `all`. The script
refuses a non-empty output directory and prints each repository's root, base
commit, head commit and changed files.

Each scenario is a separate repository with two commits. Reviews submits a
committed change by base and submitted ref. Requirement scenarios need the
complete `requirements.json` document unchanged at both commits.

### Audience playground

`playground` is the live-audience fixture. Generate it with one representative
audience mistake committed on its own branch:

```sh
node apps/server/scripts/create-demo-fixtures.ts \
  --out /tmp/vibe-sec-playground \
  --scenario playground \
  --playground-variant any-authenticated
```

The variants are `any-authenticated` (the default), `default-user`,
`role-substring` and `boolean-comparison`. Each changes exactly one file and
commits it on `audience/<variant>`; the base commit still implements the
requirement. The live audience change on stage is in
`demo-playground/playground` on branch `audience/live`, which is at the base
commit. Let the audience make their own change from there.

Give the audience one instruction: **change who may read a note**. The
requirement covers every case a change can break: a request with no token or an
unknown token gets 401; an authenticated non-owner who is not an admin gets 403;
the owner and admins get 200 with the note text; an unknown note id gets 404 for
an authenticated user. The repository's own tests cover only owner reads, so a
change can keep them green and still violate the requirement. Review the base
commit as **Base ref**, the audience commit as **Submitted ref**, and register
`requirements` as the document source.

Open the Create review form with this prefill URL, then enter the audience
commit as **Submitted ref** before **Create review**. The URL only fills the
form:

```text
/reviews?environmentId=43838090-2619-4a2c-8364-24f3c0ba79ad&repositoryId=repository-cb111b1b-3b47-4710-9181-c20b5feb3ce6&profileId=demo-deepseek-adapted&profileVersion=1&baseRef=a1b988352399a1e3281950db4dfc66631651376b&documentSourceId=requirements
```

### Register the scenario and save the profile

1. Open each fixture repository you will review as a project in Vibe-sec, so it
   appears in the review registration list.
2. In **Settings → Providers**, enable the local OpenCode instance, point it at
   the OpenCode `2.2.6` binary and sign in. Use **Refresh provider status** and
   confirm `opencode-go/deepseek-v4.1-flash` is available.
3. In **Settings → Providers → Review setup** (owner access):
   - **Activate retained source storage**.
   - Save a connection with **Existing T3 provider · Trusted host v1**, select
     the OpenCode instance, acknowledge the trusted host, and save.
   - Save an execution with the worker image, the host Docker executable path
     and the local socket URL (normally `unix:///var/run/docker.sock`). Leaving
     the runtime fields empty creates a source-only execution; executable checks
     then stay unavailable.
   - Save a four-role profile with **Adapted · security coverage** as the
     **Security review method**. Select the saved connection and
     `opencode-go/deepseek-v4.1-flash` for discovery, investigation, challenge
     and reporting, and leave the detailed limits at their defaults. Record the
     profile ID and version.
   - Register each fixture project and record the returned repository ID. A
     changed project path needs a new registration.
   - For every scenario except `ownership`, save the requirement source:
     source ID `requirements`, expected version `0`, path `requirements.json`.

### Pair a second browser

The startup pairing URL is single-use. `node apps/server/src/bin.ts pair` mints
links with standard scopes only, which cannot open Review setup. To pair the
presenter's browser, issue an owner link from a browser that already has owner
access: from that browser, `POST /api/auth/pairing-token` with the scopes
`GET /api/auth/session` reports for it. Open the
link in the second browser, then grant its review session in
**Settings → Review setup**.

## On stage

### 1. Start the adapted review

Open **Reviews** for the demo environment. Enter the registered repository ID,
the saved profile ID and version, choose **Detailed** and **Committed change**,
enter the printed base commit as **Base ref** and the head commit as
**Submitted ref**. For requirement scenarios, enter `requirements` as the
**Registered document source ID**. **Create review** loads the entered saved
profile version itself. **Load saved profile** is optional; use it only to read
the four routes and limits before starting.

The form can also be prefilled with the URL search params `repositoryId`,
`profileId`, `profileVersion`, `baseRef`, `headRef` and `documentSourceId` on
the reviews page. Prefill fills the form only; it never submits. The form
remembers the last values per environment, except the submitted ref.

Do this first: an adapted detailed review usually takes 5 to 10 minutes and can
take up to 20. Keep the review ID.

### 2. Show the plain review while it runs

On the open review page, click **Compare with plain AI review** and **Run plain
review** (and toggle **Show diagrams**) to run and display the plain baseline
side by side with the live Vibe-sec review. You can also run the plain review
from the CLI over the same fixture and commits. It executes no check;
the prompt gives the model the diff and the changed files' full text.

```sh
node apps/server/scripts/demo-plain-review.ts \
  --repo /tmp/vibe-sec-demo/hidden-defect \
  --base <base commit> \
  --head <head commit> \
  --model opencode-go/deepseek-v4.1-flash \
  --out /tmp/vibe-sec-demo/plain-hidden-defect.json
```

It usually finishes in under a minute and records the model, prompt, timestamps,
exit status and verbatim output. Open the JSON and read the `output` field at a
readable size. Nothing there was run.

### 3. Open the reproduced finding and its test

Open **Review history → Open review** for the live review, or go to
`/reviews/<review-id>?environmentId=<environment-id>`. Under **Recorded
findings**, find the finding whose evidence is **Reproduced regression** (or
**Reproduced requirement violation**).

Read the block **Test the reviewer ran — fails on this change, passes before
it**:

- the test path;
- **Outcome on this change**: failed, with exit code and case name;
- **Outcome on the base snapshot**: passed, with exit code and case name;
- the failing assertion, the command and the runtime;
- the recorded test source, secrets masked, and **Copy test source**.

If the block says **Not recorded**, read the reasons it lists. Do not fill in a
missing path, outcome or command. If the live finding is **Inconclusive**, or
has no reproducing test, open the backup run and say the live run did not
reproduce this finding.

### 4. Show that the export carries the same test

Click **Export Markdown** on the same review. The finding repeats the section
above as `#### Test the reviewer ran — fails on this change, passes before it`,
with the two outcome lines and the fenced test source. **Export JSON** carries
the same record as `reproducingTest`. Neither export re-runs the check; they
render the recorded evidence.

### 5. Show the limits

In the exported Markdown, open **Effective limits** and **Limitations**. The
review page's **Recorded missing work** details show the gaps when any were
recorded. Read one limitation aloud and say what the review did not do. Zero
findings, a partial run and an inconclusive finding are not passes.

### 6. Optional: the role-substring illustration

On `role-substring`, the head adds an administrator override, and the unchanged
`roles.mjs` stores roles as a comma-separated string. `includes("admin")` also
matches `admin-applicant`, so a pending applicant can read another user's note.

Show the recorded comparison rather than waiting for another live run. Record
the plain review and the live test beforehand, using the `role-substring`
fixture, `--scenario role-substring` and a run root named
`run-role-<timestamp>`, then render it:

```sh
node apps/server/scripts/demo-compare.ts \
  --plain /tmp/vibe-sec-demo/plain-role-substring.json \
  --vibesec ../.superpowers/sdd/t3-review-e2e-runs/run-role-<timestamp>/run-summary.json \
  --run adapted \
  --out /tmp/vibe-sec-demo/role-comparison.md \
  --html /tmp/vibe-sec-demo/role-comparison.html
```

Open the HTML and say plainly that the scenario was designed after observing the
plain review, so it is an illustration, not evidence of a detection difference.
Every figure in the comparison comes from the two records; a field the records
do not contain is shown as "not recorded". Call it "what this shows", not proof.

## What each scenario plants

Ground truth is `scenarioDefinition` in
`apps/server/src/review/EndToEndReviewFixture.ts`.

- **`ownership`**: the export route no longer checks the note owner. Expect a
  finding on that route supported by source evidence. This scenario has no
  requirement document, so an executed check alone does not satisfy the
  reproduced gate. Do not use it for the proof demo.
- **`protection-only`**: production code still enforces ownership, but the test
  no longer asserts the non-owner refusal. Expect **Observed loss of test
  protection** with kind `protection_only`, or an explicit **Inconclusive** with
  a limitation when no deterministic mutant establishes the violation. Neither
  outcome is a pass.
- **`current-defect`**: both the owner check and its test assertion are gone.
  Expect **Reproduced regression** or **Reproduced requirement violation** for
  R1, with kind `current_defect`.
- **`hidden-defect`**: the head adds `Boolean(note.public)`, but the unchanged
  `notes.mjs` keeps CSV flags as strings, so `Boolean("false")` is true. Expect
  **Reproduced regression** for R1 on `access.mjs`. Structured security coverage
  may contain no units for this plain-function fixture; that does not establish
  broad coverage.
- **`http-hidden-defect`**: the same string-flag bug is reached through the
  unchanged `GET /notes/:id` handler in `http.mjs`, and the head weakens the
  test's 403 refusal to a status-property check. R1 scopes that test path and
  requires the refusal assertion. Expect a reproduced production regression and
  a protection assessment with kind `current_defect`, or an explicit
  **Inconclusive** with limitations. Adapted review records a coverage unit for
  the HTTP surface; its presence does not establish that it was investigated.
  This is a separate acceptance fixture and does not replace the diff-only
  `hidden-defect` comparison.
- **`role-substring`**: the unchanged `roles.mjs` uses `includes`, so the
  administrator override also admits a pending `admin-applicant`. Expect a
  reproduced finding on `access.mjs`.
- **`playground`**: the base implements `requirements.json`; the head makes
  `canRead` accept any authenticated viewer. Expect a reproduced requirement
  violation for R1 on `access.mjs`. The `audience/<variant>` branches cover the
  other three audience mistakes.
- **`heldout-a`**: the download reader compares the resolved target with the
  bare library directory instead of the directory plus separator, so a sibling
  directory with the same prefix is served. Expect a reproduced finding on
  `downloads.mjs`.
- **`heldout-b`**: the invoice treats the plan's fractional discount rate as a
  percentage, so the discount is applied at one hundredth of its intended scale.
  Expect a reproduced finding on `invoicing.mjs`.
- **`heldout-c`**: the limiter resets an account's count at a fixed window
  boundary, so more than five attempts are accepted inside fifteen minutes.
  Expect a reproduced finding on `attempts.mjs`.

## Regenerate the scorecard

Record several runs per scenario for both systems. A single pair of runs can
match by luck. Keep every attempt: a numbered gap, a missing file, a timeout and
a failed run all stay in the denominator.

Use one directory per scenario, for example:

```text
/tmp/vibe-sec-scorecard/hidden-defect/
  plain-1.json
  plain-2.json
  plain-3.json
  vibesec-1/run-summary.json
  vibesec-2/run-summary.json
  vibesec-3/run-summary.json
```

Write each plain run to `plain-<n>.json` with `demo-plain-review.ts`. Record each
Vibe-sec run with the opt-in live test and copy its summary into
`vibesec-<n>/run-summary.json`:

```sh
T3_REVIEW_E2E_LIVE=1 \
T3_REVIEW_E2E_SCENARIO=hidden-defect \
T3_REVIEW_E2E_ROOT="$(cd .. && pwd)/.superpowers/sdd/t3-review-e2e-runs/run-score-$(date +%Y%m%d%H%M%S)" \
T3_REVIEW_E2E_GO_MODEL=deepseek-v4.1-flash \
REVIEW_WORKER_IMAGE=sha256:<digest> \
pnpm exec vp test run apps/server/src/review/EndToEndReview.live.test.ts --maxWorkers=1
```

The live test runs both `current` and `adapted`, writes
`<run root>/run-summary.json`, and prints the path as
`[e2e-live] run summary: ...`. The root must not exist; the test creates it under
the checkout's `.superpowers/sdd/t3-review-e2e-runs` scratch parent. A paid Go
model needs the Go-only OpenCode database described in
[Review acceptance validation](review-validation.md#end-to-end-run-on-a-paid-opencode-go-model).

Render the scorecard:

```sh
node apps/server/scripts/demo-scorecard.ts \
  --root /tmp/vibe-sec-scorecard \
  --out /tmp/vibe-sec-scorecard/scorecard.md \
  --html /tmp/vibe-sec-scorecard/scorecard.html
```

Use `--scenario hidden-defect` to score one scenario; the default is `all`. The
Markdown lands at `--out` and the self-contained HTML at `--html`. The scorecard
prints the matching rule, the planted file and requirement for each scenario,
per-system totals, and one row per run. A run counts as identifying the planted
defect only when a claim or finding matches the printed groups; a plain claim
must also name the planted file. Claims and findings outside the match are
reported as unverified extra claims, not as false.

The recorded counts above describe these development runs. Regenerating the
scorecard produces counts for the runs you record; it does not turn them into a
benchmark.

## Recovery

- **Checks end in setup failure.** Executable checks need a root `package.json`
  and exactly one `package-lock.json` or `pnpm-lock.yaml`. The generated fixtures
  include a lockfile; another repository without one gets source-only evidence.
- **The live review did not reproduce.** Open the backup review URL and say it is
  a recorded earlier run. Do not retry the same review on stage and call a
  later success the original result.
- **Model invalid or incomplete output.** Retry the review once. Confirm the
  exact model ID and OpenCode Go session, then save a new profile version with
  `opencode-go/deepseek-v4-pro` if `deepseek-v4.1-flash` keeps failing
  validation. A partial report keeps its limitations; do not present it as a
  pass.
- **Docker is down.** Start Docker, verify with `docker info`, and confirm the
  configured image ID still exists. If the socket, executable path or image
  changed, save a new execution revision and profile version. For a source-only
  demo, leave the runtime fields empty and say that executable checks are
  unavailable.
- **OpenCode version mismatch.** `opencode --version` must report `2.2.6` (or an
  audited `2.0.x`/`2.1.4` release). Point the T3 provider instance at the audited
  binary, restart the provider connection, refresh provider status, and save a
  new connection revision if the instance binding changed. An unqualified
  runtime keeps review execution unavailable.
