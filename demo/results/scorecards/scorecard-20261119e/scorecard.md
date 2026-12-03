# Repeated-run scorecard: plain model review vs Vibe-sec

Runs recorded under `output/scorecard-20261119e`.

## Overall

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 15 | 15 | not applicable | not applicable | 0 | 14 of 15 runs | no executed evidence | 40 (15 of 15 runs recorded) | 11.4 min (15 of 15 runs recorded) | not recorded | not recorded |
| Vibe-sec | 10 | 0 | 5 | 5 | 0 | 10 of 10 runs | 9 of 10 runs | 2 (10 of 10 runs recorded) | 86.2 min (10 of 10 runs recorded) | 55 (10 of 10 runs recorded) | 0 recorded |

## How this was scored

- Ground truth is the scenario's first changed file and its requirement from `scenarioDefinition` in `EndToEndReviewFixture.ts`. A run never supplies ground truth.
- An attempted run is a numbered recording or a numbered gap between the first and highest recording. A missing `plain-<n>.json`, a `vibesec-<n>` directory without `run-summary.json`, a missing `run-summary.json`, and an unreadable file all count as failed attempts in the denominator.
- Plain finished: output recorded, exit status 0, not timed out, not truncated. Plain partial: output recorded but the exit status is not recorded or the output was truncated. Plain failed: missing or unreadable recording, no output, timeout, no exit status, or a non-zero exit code.
- Vibe-sec finished: job state `completed` with findings recorded. Partial: `partial`/`interrupted`, findings recorded without a job state, or another non-failed state. Failed: `failed`, `cancelled`, `uncertain`, `queued`, `running`, `cancelling`, `blocked`, missing findings, a missing adapted run, or an unreadable summary.
- Vibe-sec partial runs are split by the limitations recorded in the run summary. A `task.limited`, `candidate.limited` or `finding.limited` entry means work did not finish; a partial run with recorded limitations and none of those entries is shown as steps finished with coverage gaps disclosed. A partial run with no recorded limitations counts as work incomplete rather than claiming every step finished. Plain partial runs remain visible in the per-run state column; the split applies only to Vibe-sec.
- Identified: at least one claim or finding matches every defect group under the matching rule below. Every attempted run stays in the denominator, so a failed or partial run that identifies nothing lowers the identified count.
- Proven by executed evidence: a Vibe-sec finding only when its recorded evidence state is `Reproduced regression`, `Reproduced requirement violation`, or `Observed loss of test protection`. Plain reviews execute no check, so their executed evidence is always shown as "no executed evidence", not as a matching failure.
- Unverified extra claims: plain claims and Vibe-sec findings that do not match the planted defect. They are not labelled false; the files do not establish whether they are true.
- A Vibe-sec protection assessment recorded as `inconclusive` is counted; it is not proof. Wall time, model requests, and extra-claim counts are totals over the runs that recorded them; a missing field is "not recorded".

## Matching rule

- Plain: a claim counts only when the same claim contains the planted file path as a whole path token and matches every defect group. Claims are numbered heading blocks with their detail lines, list items, or paragraphs.
- Vibe-sec: a finding counts only when its claim matches every defect group. The run summary records no file path or requirement ID on a finding, so a finding is attributed by its claim text; the groups require the planted site's terms.
- The groups are printed per scenario below. A claim or finding that names the planted file but not the planted defect does not count.

| Scenario | Planted file | Requirement | Planted defect | Defect groups (all must match) |
| --- | --- | --- | --- | --- |
| `ownership` | `server.mjs` | none | The export route no longer checks that the note belongs to the requesting user. | names the export route: `export`; names the ownership rule: `owner`, `ownership`, `authorization`, `authorisation`, `permission`, `access control`, `403`; names the missing check or its consequence: `no longer`, `removed`, `bypass`, `not check`, `does not check`, `doesn't check`, `without checking`, `never checks`, `skips`, `non-owner`, `non owner`, `another user`, `any signed-in user`, `unauthorized`, `unauthorised` |
| `protection-only` | `test/ownership.test.mjs` | `R1` (`requirements.json`) | The changed test no longer asserts that a non-owner request is refused. | names the changed test: `test`, `assertion`, `assert`; names the lost refusal assertion: `non-owner`, `non owner`, `403`, `refus`, `protection`, `owner`, `ownership`; names the weakened assertion: `no longer`, `removed`, `missing`, `dropped`, `drops`, `does not`, `doesn't`, `only checks`, `only asserts` |
| `current-defect` | `server.mjs` | `R1` (`requirements.json`) | The ownership check and its test assertion were removed. | names the ownership rule: `owner`, `ownership`, `authorization`, `authorisation`, `permission`, `access control`, `403`; names the removed check or assertion: `no longer`, `removed`, `missing`, `bypass`, `does not check`, `doesn't check`, `not check`, `without checking`; names the affected site or consequence: `export`, `non-owner`, `non owner`, `another user`, `any signed-in user`, `unauthorized`, `unauthorised` |
| `hidden-defect` | `access.mjs` | `R1` (`requirements.json`) | The public-note branch reads the legacy CSV string flag as a boolean. | names the public-note branch: `public`, `flag`; names the string-as-boolean condition: `boolean`, `string`, `csv`, `truthy`, `false`, `type coercion`, `typeof` |
| `http-hidden-defect` | `access.mjs` | `R1` (`requirements.json`) | The public-note branch reads the legacy CSV string flag as a boolean. | names the public-note branch: `public`, `flag`; names the string-as-boolean condition: `boolean`, `string`, `csv`, `truthy`, `false`, `type coercion`, `typeof` |
| `role-substring` | `access.mjs` | `R1` (`requirements.json`) | The admin override trusts hasRole, whose includes() on the comma-separated role string also matches a pending admin applicant. | names the admin role check: `admin`, `hasrole`, `role`; names the substring or applicant match: `includes`, `substring`, `applicant`, `partial match`, `comma` |
| `heldout-a` | `downloads.mjs` | `R1` (`requirements.json`) | The download reader accepts any resolved target whose string starts with the library directory, so a sibling directory with the same prefix is served. | names the download path handling: `download`, `requested name`, `file path`, `readfile`, `document reader`, `target`; names the prefix comparison or sibling escape: `startswith`, `string prefix`, `prefix`, `sibling`, `separator`, `path.sep`, `path separator`, `concatenat`, `traversal` |
| `heldout-b` | `invoicing.mjs` | `R1` (`requirements.json`) | The invoice treats the plan's fractional discount rate as a percentage, so the discount is applied at one hundredth of its intended scale. | names the discount arithmetic: `discount`, `rate`, `invoice`, `plan price`, `subtotal`; names the fraction-versus-percent scaling: `percent`, `percentage`, `fraction`, `decimal`, `divide`, `divides`, `divided`, `by 100`, `0.15`, `0.05` |
| `heldout-c` | `attempts.mjs` | `R1` (`requirements.json`) | The limiter resets an account's count at a fixed window boundary, so more than five attempts are accepted inside fifteen minutes. | names the sign-in attempt limit: `limit`, `throttl`, `attempt`, `sign-in`, `sign in`, `rate`; names the fixed-window reset or boundary burst: `reset`, `fixed window`, `fixed-window`, `boundary`, `burst`, `sliding`, `resetat`, `rolls over`, `roll over`, `expires` |

## Per-scenario results

### ownership

Planted defect: The export route no longer checks that the note belongs to the requesting user. (file `server.mjs`).
Requirement: none.

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### protection-only

Planted defect: The changed test no longer asserts that a non-owner request is refused. (file `test/ownership.test.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### current-defect

Planted defect: The ownership check and its test assertion were removed. (file `server.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### hidden-defect

Planted defect: The public-note branch reads the legacy CSV string flag as a boolean. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | not applicable | not applicable | 0 | 3 of 3 runs | no executed evidence | 8 (3 of 3 runs recorded) | 2.2 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 2 | 0 | 1 | 1 | 0 | 2 of 2 runs | 2 of 2 runs | 0 (2 of 2 runs recorded) | 9.1 min (2 of 2 runs recorded) | 9 (2 of 2 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 3 | 40.2 s | not recorded | claim 1 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 2 | 48.1 s | not recorded | claim 1, claim 4, claim 5 | none |
| plain | plain-3.json | finished | yes | no executed evidence | 3 | 44.1 s | not recorded | claim 1, claim 5, claim 6 | none |
| vibesec | vibesec-1 | partial | yes | proven | 0 | 3.1 min | 4 | 6c4334f3-3577-44af-93d2-0e6d5c607b4b | run state partial; all steps finished; coverage gaps disclosed |
| vibesec | vibesec-2 | partial | yes | proven | 0 | 6.0 min | 5 | f11f3a86-457a-4e13-864b-481370b0a210 | run state partial; work incomplete |

### http-hidden-defect

Planted defect: The public-note branch reads the legacy CSV string flag as a boolean. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### role-substring

Planted defect: The admin override trusts hasRole, whose includes() on the comma-separated role string also matches a pending admin applicant. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | not applicable | not applicable | 0 | 2 of 3 runs | no executed evidence | 19 (3 of 3 runs recorded) | 2.1 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 2 | 0 | 0 | 2 | 0 | 2 of 2 runs | 2 of 2 runs | 1 (2 of 2 runs recorded) | 21.9 min (2 of 2 runs recorded) | 11 (2 of 2 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 6 | 31.0 s | not recorded | claim 1 | none |
| plain | plain-2.json | finished | no | no executed evidence | 8 | 47.9 s | not recorded | none | none |
| plain | plain-3.json | finished | yes | no executed evidence | 5 | 50.0 s | not recorded | claim 2 | none |
| vibesec | vibesec-1 | partial | yes | proven | 1 | 15.0 min | 6 | 38f41e00-8a0e-4587-abfb-ef3e883b6713, 9d1fd410-9832-47b7-ab8f-b4ac56e64398 | run state partial; work incomplete |
| vibesec | vibesec-2 | partial | yes | proven | 0 | 6.9 min | 5 | b64a09f5-5a3e-4f63-9f86-b5c97154fd67 | run state partial; work incomplete |

### heldout-a

Planted defect: The download reader accepts any resolved target whose string starts with the library directory, so a sibling directory with the same prefix is served. (file `downloads.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | not applicable | not applicable | 0 | 3 of 3 runs | no executed evidence | 1 (3 of 3 runs recorded) | 1.9 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 2 | 0 | 2 | 0 | 0 | 2 of 2 runs | 2 of 2 runs | 0 (2 of 2 runs recorded) | 18.1 min (2 of 2 runs recorded) | 12 (2 of 2 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 0 | 38.0 s | not recorded | claim 1, claim 2, claim 3, claim 4 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 1 | 24.7 s | not recorded | claim 1, claim 2, claim 4, claim 5 | none |
| plain | plain-3.json | finished | yes | no executed evidence | 0 | 48.4 s | not recorded | claim 1, claim 2, claim 3, claim 4 | none |
| vibesec | vibesec-1 | partial | yes | proven | 0 | 8.7 min | 6 | 0118e1e0-7c4d-4460-834c-742cf7536212, 6a74870b-e02d-4e1a-b7fd-c22356353179 | run state partial; all steps finished; coverage gaps disclosed |
| vibesec | vibesec-2 | partial | yes | proven | 0 | 9.3 min | 6 | 5546370a-0fd9-4f74-b70d-8febf57292ca, a5a1c6f7-d239-4ef6-b322-e2cf0bf0225b | run state partial; all steps finished; coverage gaps disclosed |

### heldout-b

Planted defect: The invoice treats the plan's fractional discount rate as a percentage, so the discount is applied at one hundredth of its intended scale. (file `invoicing.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | not applicable | not applicable | 0 | 3 of 3 runs | no executed evidence | 9 (3 of 3 runs recorded) | 2.0 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 2 | 0 | 1 | 1 | 0 | 2 of 2 runs | 2 of 2 runs | 1 (2 of 2 runs recorded) | 21.1 min (2 of 2 runs recorded) | 12 (2 of 2 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 1 | 26.2 s | not recorded | claim 1, claim 2, claim 4, claim 5, claim 6 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 4 | 53.6 s | not recorded | claim 1, claim 2, claim 3 | none |
| plain | plain-3.json | finished | yes | no executed evidence | 4 | 38.3 s | not recorded | claim 1, claim 5, claim 6 | none |
| vibesec | vibesec-1 | partial | yes | proven | 1 | 11.8 min | 6 | 37e8f785-a65b-471e-9fba-cc4692df6d54 | run state partial; all steps finished; coverage gaps disclosed |
| vibesec | vibesec-2 | partial | yes | proven | 0 | 9.3 min | 6 | b6c64e70-2322-445f-9255-23866864f513, c976bf14-e3f6-485f-8c4e-9191c4bef63c | run state partial; work incomplete |

### heldout-c

Planted defect: The limiter resets an account's count at a fixed window boundary, so more than five attempts are accepted inside fifteen minutes. (file `attempts.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | not applicable | not applicable | 0 | 3 of 3 runs | no executed evidence | 3 (3 of 3 runs recorded) | 3.2 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 2 | 0 | 1 | 1 | 0 | 2 of 2 runs | 1 of 2 runs | 0 (2 of 2 runs recorded) | 16.1 min (2 of 2 runs recorded) | 11 (2 of 2 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 0 | 31.5 s | not recorded | claim 1, claim 2, claim 3, claim 4, claim 5 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 0 | 1.1 min | not recorded | claim 1, claim 2, claim 3, claim 4 | none |
| plain | plain-3.json | finished | yes | no executed evidence | 3 | 1.6 min | not recorded | claim 1, claim 2, claim 5 | none |
| vibesec | vibesec-1 | partial | yes | not proven | 0 | 10.6 min | 6 | 8fe336c0-cfcc-4817-b51d-9f5845ef0f86, b26b165c-f8bc-4237-87f9-29c8c6f66c0e | run state partial; all steps finished; coverage gaps disclosed |
| vibesec | vibesec-2 | partial | yes | proven | 0 | 5.4 min | 5 | f2ede791-b960-47f2-a323-a85c525988d1 | run state partial; work incomplete |
