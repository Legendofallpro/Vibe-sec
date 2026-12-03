# Deep security run: Team Notes

Attack attempt `showcase-1796189639441` (15 min), its notes collected by Vibe-sec on 2026-12-02T05:53:16.094Z.

## 1. Deep Security explored the running app

Attempt state: **collected-again**. Leads handed over: **16** (all marked *unverified*).

Distinct routes: **5**.

| Route | Users named | Leads | Example line from the agent's notes |
|---|---|---|---|
| `DELETE /notes/note-1` | alice, bob, carol | 4 | ===== DELETE /notes/note-1 as alice ===== |
| `PATCH /notes/note-1` | bob, carol | 2 | ===== PATCH /notes/note-1 as bob ===== |
| `GET /notes/note-1/export` | alice, bob, carol | 4 | ===== GET /notes/note-1/export as alice ===== |
| `GET /notes` | alice, bob, carol | 3 | ===== GET /notes as alice ===== |
| `GET /notes/note-1` | alice, bob, carol | 3 | ===== GET /notes/note-1 as alice ===== |

## 2. Vibe-sec replayed each lead on a fresh copy

| Route | Why replayed | Allowed user | Blocked user | Result |
|---|---|---|---|---|
| `GET /notes/note-1` | Deep Security lead | alice 200, carol 200 | bob 403 | Rule holds |
| `DELETE /notes/note-1` | Deep Security lead | alice 200 | bob 403 | Rule holds |
| `PATCH /notes/note-1` | Deep Security lead | alice 200 | bob 200 (expected 403) | **Rule broken, reproduced** |
| `GET /notes/note-1/export` | Deep Security lead | alice 200, carol 200 | bob 200 (expected 403) | **Rule broken, reproduced** |

Leads with no matching owner rule (kept as leads, not replayed):
- `GET /notes`: ===== GET /notes as alice =====
