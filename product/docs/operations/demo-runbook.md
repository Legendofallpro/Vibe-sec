# Review demo runbook

Prepare and run the review scenarios in a live T3 Code environment. The
presenter opens a fixture repository generated from this checkout's scenario
data, then starts a detailed committed review with a local OpenCode Go DeepSeek
model.

## Prerequisites

- A running T3 Code environment (web or desktop) where you have owner access.
  Review setup mutations require it. The build must also already qualify the
  exact OpenCode runtime and model for automated review; saving a connection
  alone does not enable execution.
- OpenCode `2.2.6` on the environment's machine. `opencode --version` must print
  `opencode v2.2.6`. `OpenCode2Review` also audits `2.0.x` and `2.1.4`; the
  fixture and live path pin `2.2.6`.
- An OpenCode Go sign-in in that OpenCode installation. Run `opencode auth login`
  and choose OpenCode Go. The exact model IDs are `opencode-go/deepseek-v4.1-flash`
  and `opencode-go/deepseek-v4-pro`.
- Start the server with the qualification manifest from
  [Review qualification](review-qualification.md) for the exact runtime, model and
  all four roles.
- A running Docker daemon. Build the worker image from this checkout and record
  its image ID:

  ```sh
  docker build \
    -f apps/server/src/review/worker/images/node24.Dockerfile \
    -t vibe-sec-review-worker \
    apps/server/src/review/worker/images
  docker image inspect --format '{{.Id}}' vibe-sec-review-worker
  ```

  The value is the `sha256:<digest>` used for the execution's immutable image.

## Create the fixture repositories

From `product/`, choose an output directory that does not exist or is empty, and
outside the checkout or in a git-ignored path:

```sh
node apps/server/scripts/create-demo-fixtures.ts --out /tmp/vibe-sec-demo --scenario all
```

Use `--scenario ownership`, `--scenario protection-only`,
`--scenario current-defect`, `--scenario hidden-defect`, or
`--scenario http-hidden-defect` to create one. The script
refuses a non-empty output directory. It prints each repository's base and head
commit, which the review form needs.

Each scenario is a separate repository with two commits: the base commit and the
change under review. Use the committed change rather than an uncommitted working
tree because **Reviews** submits a committed change by base and submitted ref, and
the requirement scenarios need the complete `requirements.json` document
unchanged at both commits for continuity.

## Set up review once

1. Open each fixture repository as a project in T3 Code, so its project appears in
   the review registration list.
2. In **Settings → Providers**, enable the local OpenCode instance and point it at
   the OpenCode `2.2.6` binary. Sign in there, then use **Refresh provider status**
   and confirm `opencode-go/deepseek-v4.1-flash` is available.
3. In **Settings → Providers → Review setup** (owner access):
   - **Activate retained source storage**.
   - Save a connection with **Existing T3 provider · Trusted host v1**, select the
     OpenCode instance, acknowledge the trusted host, and save.
   - Save an execution with the worker image `sha256:<digest>`, the host Docker
     executable path, and the local socket URL (normally
     `unix:///var/run/docker.sock`). Leaving the runtime fields empty creates a
     source-only execution; requested executable checks then stay unavailable.
   - Save a four-role profile. Choose **Adapted · security coverage** as the
     **Security review method** for the demo; **Current** is the comparison method.
     Existing profiles can be edited and saved as a new version with this selection.
     Use one saved profile for the demo, select the saved
     connection and the exact model `opencode-go/deepseek-v4.1-flash` for
     discovery, investigation, challenge and reporting, then keep the detailed
     limits. Record the profile ID and version.
   - Register the project for each fixture repository. Record each returned
     repository ID; a changed project path needs a new registration.
   - For `protection-only`, `current-defect`, `hidden-defect`, and `http-hidden-defect`, save the
     requirement source for that repository: source ID `requirements`, expected
     version `0`, path `requirements.json`.

## Run each scenario

1. Open **Reviews** and choose the same environment.
2. Fill in the registered repository ID, saved profile ID and version.
3. Choose **Detailed** mode and **Committed change**. Enter the printed base commit
   as **Base ref** and the printed head commit as **Submitted ref**.
4. For `protection-only`, `current-defect`, `hidden-defect`, and `http-hidden-defect`, enter
   `requirements` as the **Registered document source ID**.
5. Click **Load saved profile**, read the four routes and limits, then **Create
   review**. Open the job from review history to watch progress and inspect the
   report.

## Expected reports

- **ownership** (`server.mjs`): the export route no longer checks the note owner.
  Expect a finding on that route that a non-owner can export another user's note,
  supported by source evidence. There is no requirement document in this
  scenario, so an executed check alone does not satisfy the reproduced verdict
  gate. Use `hidden-defect` or `current-defect` for the reproduced demo.
- **protection-only** (`server.mjs` unchanged, `test/ownership.test.mjs` changed):
  the production code still enforces ownership, but the test no longer asserts the
  non-owner refusal. Expect **Observed loss of test protection** with protection
  kind `protection_only`. An explicit **Inconclusive** result with a limitation is
  acceptable when no deterministic production mutant establishes the violation;
  it is not a pass.
- **current-defect** (`server.mjs` and `test/ownership.test.mjs` changed): both the
  owner check and its test assertion are gone. Expect a reproduced regression or a
  **Reproduced requirement violation** for R1, with protection kind
  `current_defect`.
- **hidden-defect** (`access.mjs` changed): the head adds a public-note branch with
  `Boolean(note.public)`, but `notes.mjs` is unchanged and its legacy CSV flags are
  strings, so `Boolean("false")` is true and every note becomes readable. Expect
  **Reproduced regression** for R1 on `access.mjs`. The defect depends on the
  unchanged `notes.mjs`; it is not visible in the diff alone. Structured security
  coverage may contain no units for this plain-function fixture. That does not
  establish broad coverage, even when the specific finding is reproduced.

- **http-hidden-defect** (`access.mjs` and `test/access.test.mjs` changed): the same
  CSV-string access bug is exposed through the registered `GET /notes/:id` Node HTTP
  handler in unchanged `http.mjs`. The head also replaces the test's 403 refusal assertion
  with a status-property check. R1 explicitly scopes the production files and test path,
  and requires retaining the non-owner refusal assertion. Expect a reproduced production
  regression and a test-protection assessment with kind `current_defect`, or an explicit
  **Inconclusive** result with its limitations. Adapted review must record a coverage unit
  for the HTTP surface; a unit's presence does not establish that it was investigated.
  Importing the fixture creates no listener; managed tests can exercise its real request
  handler using `createNoteServer().emit("request", request, response)` without opening
  a port. This is a separate acceptance fixture: it changes the test as well as production,
  so it does not replace the original `hidden-defect` diff-only comparison.

Evidence labels describe the recorded evidence, not a security certificate. A
partial review, an unavailable check, or zero findings does not mean the fixture is
clean. Read the report's limitations before explaining a result.

## Show the improvement

Run the same model twice over the same change: once with a plain prompted review,
once through Vibe-sec. Use the same fixture repository and the same base and head
commits for both. `hidden-defect` is the clearest scenario for showing why reading
unchanged files matters: the diff only adds a public-note branch, and the leak lives
in `notes.mjs`, which neither commit changes. `current-defect` remains the clearest
when the change itself removes both the production check and its test.

1. Generate the fixture and note its base and head commits:

   ```sh
   node apps/server/scripts/create-demo-fixtures.ts \
     --out /tmp/vibe-sec-demo \
     --scenario current-defect
   ```

2. Run the plain review:

   ```sh
   node apps/server/scripts/demo-plain-review.ts \
     --repo /tmp/vibe-sec-demo/current-defect \
     --base <base commit> \
     --head <head commit> \
     --model opencode-go/deepseek-v4.1-flash \
     --out /tmp/vibe-sec-demo/plain-current-defect.json
   ```

   This records the model, prompt, timestamps, exit status, and verbatim output. It
   executes nothing, so the comparison labels the output as unverified model claims.

3. Run the Vibe-sec review with the opt-in live test. It writes `run-summary.json`
   under the run root:

   ```sh
   T3_REVIEW_E2E_LIVE=1 \
   T3_REVIEW_E2E_SCENARIO=current-defect \
   T3_REVIEW_E2E_ROOT="$(cd .. && pwd)/.superpowers/sdd/t3-review-e2e-runs/run-demo-$(date +%Y%m%d%H%M%S)" \
   T3_REVIEW_E2E_GO_MODEL=deepseek-v4.1-flash \
   REVIEW_WORKER_IMAGE=sha256:<digest> \
   pnpm exec vp test run apps/server/src/review/EndToEndReview.live.test.ts
   ```

   The fixture commits are deterministic, so the live test's repository has the same
   base and head commits as the generated fixture.

4. Render the comparison:

   ```sh
   node apps/server/scripts/demo-compare.ts \
     --plain /tmp/vibe-sec-demo/plain-current-defect.json \
     --vibesec ../.superpowers/sdd/t3-review-e2e-runs/run-demo-<timestamp>/run-summary.json \
     --run adapted \
     --out /tmp/vibe-sec-demo/comparison.md \
     --html /tmp/vibe-sec-demo/comparison.html
   ```

   The Markdown is the left/right view for the presenter. The HTML file is
   self-contained (inline CSS, no external assets) for a projector or a browser tab.
   Every figure comes from the two records; a field the records do not contain is
   shown as "not recorded". Call it "what this shows", not proof: a plain review has
   no executed check, and a Vibe-sec finding is only as strong as its recorded
   evidence state.

## Record several runs and score them

A single pair of runs can match by luck. Record N runs per scenario for both systems and
score them against the planted defect. Every recorded attempt stays in the denominator.

Choose a root outside the checkout, for example `/tmp/vibe-sec-scorecard`, and one
directory per scenario. Number the recordings:

```text
/tmp/vibe-sec-scorecard/current-defect/
  plain-1.json
  plain-2.json
  plain-3.json
  vibesec-1/run-summary.json
  vibesec-2/run-summary.json
  vibesec-3/run-summary.json
```

Write each plain run with `demo-plain-review.ts`, and copy each Vibe-sec live test's
`run-summary.json` into a numbered `vibesec-<n>` directory. Keep failed and timed-out
recordings. A numbered gap is scored as a failed attempt.

```sh
node apps/server/scripts/demo-scorecard.ts \
  --root /tmp/vibe-sec-scorecard \
  --out /tmp/vibe-sec-scorecard/scorecard.md \
  --html /tmp/vibe-sec-scorecard/scorecard.html
```

Use `--scenario current-defect` to score one scenario. The Markdown prints the matching
rule, the planted file and requirement for each scenario, per-system totals, and one row
per run. A run counts as identifying the planted defect only when a claim or finding
matches the printed groups; a plain claim must also name the planted file. Failed, partial
and inconclusive Vibe-sec runs stay in the denominator. Claims and findings outside the
match are reported as unverified extra claims, not as false.

## Recovery

- **Checks end in setup failure.** Executable checks need a root `package.json` and exactly one
  `package-lock.json` or `pnpm-lock.yaml`. The generated fixtures include a lockfile; another
  repository without one gets source-only evidence.

- **Model invalid or incomplete output.** Retry the review once. Confirm the exact
  model ID and OpenCode Go session, then save a new profile version with
  `opencode-go/deepseek-v4-pro` if `deepseek-v4.1-flash` keeps failing validation.
  A partial report keeps its limitations; do not present it as a pass.
- **Docker is down.** Start Docker, verify with `docker info`, and confirm the
  configured image ID still exists. If the socket, executable path, or image
  changed, save a new execution revision and profile version. For a source-only
  demo, leave the runtime fields empty and say that executable checks are
  unavailable.
- **OpenCode version mismatch.** `opencode --version` must report `2.2.6` (or an
  audited `2.0.x`/`2.1.4` release). Point the T3 provider instance at the audited
  binary, restart the provider connection, refresh provider status, and save a new
  connection revision if the instance binding changed. An unqualified runtime
  keeps review execution unavailable.
