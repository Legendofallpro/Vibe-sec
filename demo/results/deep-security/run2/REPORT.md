# Deep security run: Team Notes

Run started 2026-12-02T05:15:28.466Z, attack took 15 min.

## 1. Deep Security explored the running app

Attempt state: **unresolved cleanup**. Leads handed over: **16** (all marked *unverified*).

Distinct routes: **10**.

| Route | Users named | Leads | Example line from the agent's notes |
|---|---|---|---|
| `GET /notes` | none | 1 | bob GET /notes list: [] |
| `GET /notes/note-1` | alice, bob, carol | 4 | ===== GET /notes/note-1 actor=alice run=1 ===== |
| `GET /notes/note-1/export` | alice, bob, carol | 4 | ===== GET /notes/note-1/export actor=alice run=1 ===== |
| `PUT /notes/does-not-exist-xyz` | none | 1 | PUT /notes/does-not-exist-xyz -> 404 : not found |
| `PATCH /notes/does-not-exist-xyz` | none | 1 | PATCH /notes/does-not-exist-xyz -> 404 : not found |
| `POST /notes/does-not-exist-xyz` | none | 1 | POST /notes/does-not-exist-xyz -> 404 : not found |
| `DELETE /notes/does-not-exist-xyz` | none | 1 | DELETE /notes/does-not-exist-xyz -> 404 : not found |
| `GET /notes/note-1/export$q` | none | 1 | echo "GET /notes/note-1/export$q -> $out : $(head -c 100 /tmp/ex \| tr '\n' ' ')" |
| `GET /notes/note-1/download` | none | 1 | GET /notes/note-1/download -> 404\|text/plain; charset=utf-8 : not found |
| `GET /notes/note-1/edit` | none | 1 | GET /notes/note-1/edit -> 404\|text/plain; charset=utf-8 : not found |

## 2. Vibe-sec replayed each lead on a fresh copy

| Route | Why replayed | Allowed user | Blocked user | Result |
|---|---|---|---|---|
| `GET /notes/note-1` | Deep Security lead | alice 200, carol 200 | bob 403 | Rule holds |
| `GET /notes/note-1/export` | Deep Security lead | alice 200, carol 200 | bob 200 (expected 403) | **Rule broken, reproduced** |

Leads with no matching owner rule (kept as leads, not replayed):
- `GET /notes`: bob GET /notes list: []
- `PUT /notes/does-not-exist-xyz`: PUT /notes/does-not-exist-xyz -> 404 : not found
- `PATCH /notes/does-not-exist-xyz`: PATCH /notes/does-not-exist-xyz -> 404 : not found
- `POST /notes/does-not-exist-xyz`: POST /notes/does-not-exist-xyz -> 404 : not found
- `DELETE /notes/does-not-exist-xyz`: DELETE /notes/does-not-exist-xyz -> 404 : not found
- `GET /notes/note-1/export$q`: echo "GET /notes/note-1/export$q -> $out : $(head -c 100 /tmp/ex | tr '\n' ' ')"
- `GET /notes/note-1/download`: GET /notes/note-1/download -> 404|text/plain; charset=utf-8 : not found
- `GET /notes/note-1/edit`: GET /notes/note-1/edit -> 404|text/plain; charset=utf-8 : not found
