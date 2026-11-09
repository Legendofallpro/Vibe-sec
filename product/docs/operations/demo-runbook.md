# Review demo runbook

Prepare and run the three review scenarios in a live T3 Code environment. The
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

Use `--scenario ownership`, `--scenario protection-only`, or
`--scenario current-defect` to create one. The script refuses a non-empty output
directory. It prints each repository's base and head commit, which the review
form needs.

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
   - Save a four-role profile. Use one saved profile for the demo, select the saved
     connection and the exact model `opencode-go/deepseek-v4.1-flash` for
     discovery, investigation, challenge and reporting, then keep the detailed
     limits. Record the profile ID and version.
   - Register the project for each fixture repository. Record each returned
     repository ID; a changed project path needs a new registration.
   - For `protection-only` and `current-defect`, save the requirement source for
     that repository: source ID `requirements`, expected version `0`, path
     `requirements.json`.

## Run each scenario

1. Open **Reviews** and choose the same environment.
2. Fill in the registered repository ID, saved profile ID and version.
3. Choose **Detailed** mode and **Committed change**. Enter the printed base commit
   as **Base ref** and the printed head commit as **Submitted ref**.
4. For `protection-only` and `current-defect`, enter `requirements` as the
   **Registered document source ID**.
5. Click **Load saved profile**, read the four routes and limits, then **Create
   review**. Open the job from review history to watch progress and inspect the
   report.

## Expected reports

- **ownership** (`server.mjs`): the export route no longer checks the note owner.
  Expect a finding on that route that a non-owner can export another user's note,
  supported by source evidence. If a managed check reproduces it, the report may
  show **Reproduced regression**. There is no requirement document in this
  scenario.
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

Evidence labels describe the recorded evidence, not a security certificate. A
partial review, an unavailable check, or zero findings does not mean the fixture is
clean. Read the report's limitations before explaining a result.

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
