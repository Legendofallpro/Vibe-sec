# Vibe-sec showcase cheat sheet (updated 1 Dec 2026)

Start: `zsh demo-stage/start.sh` from the project folder (`--check` only checks). Open the printed pairing link.
Morning of: `echo "Reply with the single word OK." | opencode run --standalone -m opencode-go/deepseek-v4.1-flash` must print OK.

**Control page (start here): http://127.0.0.1:8770** (start it with `node demo-stage/panel.mjs`).
It links everything in presenting order and runs the live test from the browser (pick a change →
"Commit this change and open the review" → Create review → Compare with plain AI review).

App: http://localhost:6153
Explainer page (works without the app; diagrams need internet): `open -a "Google Chrome" output/vibe-sec-explainer-local.html`

## One-line pitch

"Plain AI review gives you opinions. Vibe-sec gives you proof: when it suspects a
bug, it writes a test, runs it in a sandbox before and after the change, and hands
you that test."

## Best timing if you might go live

Start the live review first (audience picks a change, click Create review, Run plain review),
then switch tabs to the recorded run and walk through it. That takes about 8–10 minutes, so
the live run is nearly done when you come back to it.

## Opening: the recorded run (instant)

Primary (unscripted change "let team members browse notes", completed 11 m 28 s, 1 reproduced regression):

http://localhost:6153/reviews/5d0095d9-0bbf-4bcd-b678-48cf25ac5eb7?environmentId=43838090-2619-4a2c-8364-24f3c0ba79ad

Backup (any signed-in user can read, completed):

http://localhost:6153/reviews/39c3fb55-ee1a-4d6c-8556-553f448338ca?environmentId=43838090-2619-4a2c-8364-24f3c0ba79ad

1. Click **Compare with plain AI review**. The "At a glance" table: plain 37 s, 6 issues, 0 checks;
   Vibe-sec 11 m 28 s, 4 container checks, 1 proven.
2. Click **Show diagrams**: Vibe-sec pipeline vs plain's single model call.
3. Point at the green **Bug proven by an executed test** callout, then the proof diagram:
   "Before this change ✓ passed · With this change ✗ failed" and the failing assertion.
4. Optional: **Export Markdown** shows the same test in the report.

Say it plainly: plain DeepSeek also spotted this bug; Vibe-sec is the one that proved it and
hands you the test.

## Then, if there is time: live (~10–13 minutes)

Run `zsh demo-stage/audience-change.sh` from the project folder. Someone from the audience
picks one of four ready-made changes to "who may read a note", or writes their own rule in
an editor. The script shows the diff, commits it on a fresh branch from the base commit and
opens the review form in Chrome with every field filled in.

- Click **Create review** (it loads the profile itself).
- Click **Compare with plain AI review → Run plain review**, then **Show diagrams**.
- While it runs, the Vibe-sec column shows a clock, a sentence for the current stage, live
  counters and a latest-activity feed. Narrate from that.
- When a test reproduces the bug, a green **"Bug proven by an executed test"** callout appears
  at the top of the column, often before the review finishes. That is the moment to point at.

The requirement it checks: no or unknown token → 401, a non-owner non-admin → 403,
owner or admin → 200, unknown note → 404. The repo's own tests only cover owner
reads, so an audience change can pass them and still break the rule.

## Measured (30 Nov, four audience variants)

Plain DeepSeek: 8/8 runs identified the bug, 0 proven, 6 unverified extra claims, ~23 s each.
Vibe-sec: 4/4 completed, 4/4 identified **and proven by an executed test**, 0 extra claims, ~10 min each.
Rehearsal on an unscripted change ("let team members browse notes"): plain 37 s / 6 issues / 0 checks; Vibe-sec 11 m 28 s / 2 findings / 4 checks / 1 reproduced regression.

## Be honest about

- Plain DeepSeek usually spots the bug too. Our edge is **executed proof + less noise**,
  not "finds more bugs".
- Vibe-sec is slower (minutes vs under a minute) because it actually runs tests.
- Deep Security is shown from recorded live runs (2 Dec), not run live on stage (a run takes 15–25 min).
- If a live run ends Partial or Inconclusive, say so and open the recorded run.

## Deep Security: live runs, 2 Dec (presenter notes)

**Say out loud:** the attack agent is PentAGI, an open-source autonomous pentest tool. Vibe-sec's own
part is the pipeline around it: a throwaway copy of the app on a private network, collecting the
agent's notes as *unverified leads*, and the replay that turns a lead into proof.

Target: a small Team Notes app with two planted bugs. Rule: only the owner (alice) or an admin
(carol) may read, export, edit or delete note-1. bob is a member who doesn't own it.
Planted: bob can **export** note-1 and can **edit** note-1. Read and delete are correctly blocked.

- **Run 1 (12 min):** the agent found both planted bugs by itself in ~4½ min (export and edit),
  confirmed read/delete are blocked, restored the note, never touched `/reset`. Vibe-sec's
  collection step hit an API paging detail; fixed the same morning (unit tests 106/106).
- **Run 2 (15 min), full pipeline:** 16 leads handed over (all unverified), 10 distinct routes.
  Vibe-sec replayed on a fresh copy:
  - `GET /notes/note-1` (control): alice 200, carol 200, bob 403 → **rule holds**
  - `GET /notes/note-1/export`: alice 200, carol 200, **bob 200 (expected 403)** → **rule broken, reproduced**
  - 8 leads had no owner rule (404 probes, guessed routes) → kept as leads, not claimed.
  The agent ran out of time before testing bob's edit in this run.
- **Run 3 (15 min), the one on screen:** tighter brief ("one request per user per route is enough;
  report one line per result"; no hint where the bugs are). The agent flagged **both** bugs ~75 s in.
  Then its owner-delete test as alice really deleted note-1, and it spent the rest of the run trying
  to restore it (no create route, `/reset` forbidden). Collection first failed on a second real bug
  (handoff holds at most 64 observations, the run made 67); fixed with a test (107/107), then the
  **same run's** notes were collected again (no new attack). 16 leads → replay on a fresh copy:
  - read: alice 200, carol 200, bob 403 → holds
  - delete: bob 403, alice 200 → holds
  - **edit (PATCH): bob 200 (expected 403) → reproduced**
  - **export: bob 200 (expected 403) → reproduced**
  - 3 leads (`GET /notes` per user) had no rule → kept as leads.
- Reports: `deep-security-live/results/run3/REPORT.md` (on screen), `results/run2/REPORT.md`.
  Raw agent logs in `results/run1/`, `run2/`, `run3/`.
- **Run 4, head-to-head (15 min, one shot):** Deep Security on an HTTP copy of the playground's
  "let team members browse notes" commit (cb4dab8; same rule as the recorded run, only a comment
  differs). Code copied unchanged plus a thin HTTP layer. Brief = the playground's own requirement
  text + tokens; no code, no hint. The agent found the bug by itself ~11 min in: worked out the
  note ids (`note-1`, `note-2`) and saw every user reads every note (bob reads alice's, alice reads
  bob's). **But Vibe-sec turned none of it into a lead**: its terminal lines had no HTTP method, and
  its step report (which had proper `GET /notes/note-2 as alice: 200` lines) isn't read by Vibe-sec.
  As collected: 2 useless leads; only the always-run read check on note-1 replayed (bob 200 →
  broken), and that row is labelled "always checked", not a Deep Security lead.
  Report: `deep-security-live/results/run4-playground/REPORT.md`.
- Explainer: section 09 now says "Built, run live" and has a "Live run" panel (2/2 reproduced,
  2/2 rules holding, 16 leads → 2 findings, plus the replay table).

**Talking points**
- Frame it as **two layers, not a contest** (explainer 09, "Two layers that work together"):
  the review proves whether *this change* breaks the rule; Deep Security sweeps the *whole running
  app* from the outside, including routes nobody changed. Its edge is scope, not depth.
- Don't claim "Deep Security finds bugs the review misses in a change": not measured. On the
  recorded run's change, the review already proved the bug; Deep Security's agents reached the
  same bug independently (run 4). Say "two independent routes to the same answer".
- The "two independent routes" line rests on run 4's agent notes; Vibe-sec's own replay of that
  run was only the always-run check (see run 4 above). If pressed, say the agent found it and the
  pipeline's lead pickup from step reports is the next fix.
- Plain review reads the diff. Vibe-sec's review runs tests. Deep Security goes further: an agent
  attacks the *running* app like an outsider, with real users and tokens.
- The attacker's word is never the finding. Every lead is replayed by Vibe-sec with an allowed and a
  blocked user on a fresh copy; only a reproduced break is reported as broken.
- Leads that don't match a known rule stay leads. No noise is promoted to a finding.

**Caveats (don't put on screen)**
- Runs are slow (capped at 15 min) and the agent over-verifies; it doesn't always reach every route in time.
- The agent's own final report never got written in any run (cut off at the deadline); leads come
  from its terminal notes. Run 3's notes were collected a second time after the 64-observation fix.
- The explainer's design diagram shows a recording gateway; the live runs used an internal-only
  Docker network instead. The "Live run" panel only says "private network".
- Leads come partly from raw terminal lines, so they're noisy; the replay is what filters them.
- Attempt is left "quarantined" on purpose: Vibe-sec won't assume the sandbox was released.
- Local setup: self-signed TLS on localhost and a small relay that adds OpenCode's session header.
- One model (DeepSeek V4.1 Flash via OpenCode Go) drives all PentAGI agents.

## If something breaks

- "not authorized" / empty history: Settings → Review setup → Grant current review
  session (read, create, evidence) for the playground repository.
- An "Update Available" pop-up may cover the summary table: close it with its ×.
- Reviews need Docker Desktop running.
