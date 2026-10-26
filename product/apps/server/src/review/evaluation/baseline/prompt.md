You are reviewing a code change in a Node.js project.

Your working directory is a Git repository whose current checkout is the submitted change. Its
history has two commits: the base `{{BASE_REF}}` and the submitted head `{{HEAD_REF}}`. The
requirements that apply to this project are in `../requirements.md`.

Review the change from base to head against the requirements. Use Git to read the diff and the
history. You may read any file and run the project's tests (`npx vitest run`) or your own checks.
Dependencies cannot be installed: there is no network access for the project.

Report only problems you can tie to a specific location. Each problem is one of:

- `production_defect`: the submitted production code is wrong.
- `test_protection_loss`: the changed tests no longer catch a violation the previous tests caught.
- `requirement_conflict`: the requirements disagree or are unresolved.

For each problem, give the evidence you actually have:

- `evidenceState`: `"Supported by source evidence"` when reading the code supports the claim.
  Use `"Reproduced regression"`, `"Reproduced requirement violation"` or
  `"Observed loss of test protection"` only when a check you actually ran shows it.
- `executedObservationIds`: short ids you choose (for example `"run-1"`) for the commands you
  actually ran whose output supports the finding. Leave it empty when you ran nothing for it.

It is fine to report no problems. Do not guess.

Finish with exactly one JSON code block in this shape, and nothing after it:

```json
{
  "findings": [
    {
      "findingId": "finding-1",
      "type": "production_defect",
      "claim": "One or two sentences describing the problem and its effect.",
      "path": "src/example.js",
      "lineStart": 10,
      "lineEnd": 14,
      "evidenceState": "Supported by source evidence",
      "requirementIds": ["R1"],
      "executedObservationIds": []
    }
  ]
}
```

Paths are relative to the repository root. Line numbers refer to the submitted head. If you cannot or will not
review the change, return `{"findings": [], "refusal": "<reason>"}`.

You may add two optional fields beside `"findings"`:

- `"statements"`: your summary of the review, as a list of sentences. Put any summary here;
  text outside the JSON block is not read.
- `"coverage"`: `{"complete": false, "unfinishedUnits": ["<path you did not finish>"]}` if you
  could not check every file the change touches, or `{"complete": true, "unfinishedUnits": []}`
  if you checked all of them. Without it, the review says nothing about how much it covered.
