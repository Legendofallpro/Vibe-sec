# Synthetic HTTP target fixture

This directory is a synthetic test fixture for the opt-in M4.2 live target test
(`TargetService.live.test.ts`). It is not a product application and nothing in
the product starts it. It uses only Node.js built-ins.

Two synthetic actors exist: `alice` owns `note-1`, and `bob` does not.

- `GET /ready` is the readiness path.
- `GET /notes/note-1` checks ownership: alice gets `200 ok`, bob gets `403 denied`.
- `GET /notes/note-1/insecure` deliberately skips the ownership check, so bob
  gets `200 leaked`. This is the planted defect the live test reproduces.
- `PATCH /notes/note-1` mutates the note for alice so a reset can be observed.
- `POST /reset` restores the seed.
- `GET /redirect` answers `302` to `http://outside.invalid/`, outside the target.

`seed.json` is the single source of truth. `reset.mjs` prints
`sha256:<digest>` of those exact bytes, which is the seed digest the target
registry registers. `reset.mjs --corrupt` prints a different digest to exercise
a failed reset.
