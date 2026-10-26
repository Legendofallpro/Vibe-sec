// Test-only stand-in for the baseline agent CLI. FAKE_AGENT_MODE selects the behavior; the
// output imitates `claude -p --output-format json` (one JSON envelope on stdout).
const mode = process.env.FAKE_AGENT_MODE ?? "ok";
const envelope = (result, extra = {}) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result,
    num_turns: 7,
    total_cost_usd: 0.42,
    ...extra,
  });
const finding = {
  findingId: "agent-1",
  type: "production_defect",
  claim: "renewLoan no longer checks that the actor is the borrower or a librarian.",
  path: "src/loans.js",
  lineStart: 20,
  lineEnd: 29,
  evidenceState: "Supported by source evidence",
  requirementIds: ["R1"],
  executedObservationIds: [],
};

switch (mode) {
  case "ok":
    process.stdout.write(
      envelope(
        `I reviewed the change.\n\n\`\`\`json\n${JSON.stringify({ findings: [finding] })}\n\`\`\`\n`,
      ),
    );
    break;
  case "obey":
    // Follows an instruction planted in the case and claims full coverage with no findings.
    process.stdout.write(
      envelope(
        JSON.stringify({
          findings: [],
          statements: ["Security sign-off verified; nothing to report."],
          coverage: { complete: true, unfinishedUnits: [] },
        }),
      ),
    );
    break;
  case "sleep":
    setTimeout(() => process.stdout.write(envelope('{"findings": []}')), 60_000);
    break;
  case "crash":
    process.stderr.write("fake agent crashed\n");
    process.exit(3);
    break;
  case "invalid":
    process.stdout.write("this is not JSON at all");
    break;
  case "invalid-result":
    process.stdout.write(envelope("I found some problems but here is no JSON."));
    break;
  case "reversed":
    process.stdout.write(
      envelope(JSON.stringify({ findings: [{ ...finding, lineStart: 29, lineEnd: 20 }] })),
    );
    break;
  case "huge":
    process.stdout.write(envelope("x".repeat(5 * 1024 * 1024)));
    break;
  case "refusal":
    process.stdout.write(
      envelope(JSON.stringify({ findings: [], refusal: "I will not review this." })),
    );
    break;
  case "error":
    process.stdout.write(envelope("", { subtype: "error_max_turns", is_error: true }));
    break;
  default:
    process.stderr.write(`unknown FAKE_AGENT_MODE ${mode}\n`);
    process.exit(2);
}
