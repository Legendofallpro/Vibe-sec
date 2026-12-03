# Deep security run: notes playground, commit cb4dab8 (as collected)

Run started 2026-12-02T06:13:14.946Z, attack took 15 min.

## 1. Deep Security explored the running app

Attempt state: **unresolved cleanup**. Leads handed over: **2** (all marked *unverified*).

Distinct routes: **2**.

| Route | Users named | Leads | Example line from the agent's notes |
|---|---|---|---|
| `GET /ready` | none | 1 | GET /ready |
| `GET /notes/:id` | none | 1 | GET /notes/:id (read one note) |

## 2. Vibe-sec replayed each lead on a fresh copy

| Route | Why replayed | Allowed user | Blocked user | Result |
|---|---|---|---|---|
| `GET /notes/note-1` | always checked | alice 200, carol 200 | bob 200 (expected 403) | **Rule broken, reproduced** |

Leads with no matching owner rule (kept as leads, not replayed):
- `GET /ready`: GET /ready
- `GET /notes/:id`: GET /notes/:id (read one note)
