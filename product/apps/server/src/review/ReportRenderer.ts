import * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Store from "./ReviewStore.ts";
import * as Evidence from "./ManagedEvidence.ts";
import * as Result from "./worker/VitestResult.ts";
import * as Policy from "./EvidencePolicy.ts";

export interface ExportArtifact {
  readonly format: "json" | "markdown";
  readonly mediaType: string;
  readonly filename: string;
  readonly content: string;
}
export class ReportRenderer extends Context.Service<
  ReportRenderer,
  {
    readonly render: (
      job: C.ReviewJob,
      format: "json" | "markdown",
    ) => Effect.Effect<ExportArtifact, C.ReviewError>;
  }
>()("t3/review/ReportRenderer") {}
/** Exports carry public identities and recorded facts, never backend roots or credential fields. */
const sanitize = (value: unknown, roots: ReadonlyArray<string>): unknown => {
  if (typeof value === "string") {
    const text = roots.reduce(
      (text, root) => (root ? text.replaceAll(root, "[snapshot]") : text),
      value,
    );
    return text.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[^\s"']+)/g, "[redacted]");
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item, roots));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) =>
            !/^(?:root|home|executable|dockerPath|dockerHost|handle|authorization|password|secret|apiKey|accessToken)$/i.test(
              key,
            ),
        )
        .map(([key, item]) => [key, sanitize(item, roots)]),
    );
  return value;
};
const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const render = Effect.fn("ReportRenderer.render")(function* (
    requested: C.ReviewJob,
    format: "json" | "markdown",
  ) {
    if (format !== "json" && format !== "markdown")
      return yield* error("INVALID_FORMAT", "The requested report format is unsupported.");
    const job = yield* store.get(requested.id);
    if (
      !job ||
      Result.canonicalJson(job.input) !== Result.canonicalJson(requested.input) ||
      job.snapshotId !== requested.snapshotId ||
      job.baseSnapshotId !== requested.baseSnapshotId
    )
      return yield* error("EVIDENCE_DENIED", "The report job does not match the accepted review.");
    const snapshot = yield* store.getSnapshot(job.snapshotId);
    const base = yield* store.getSnapshot(job.baseSnapshotId);
    if (!snapshot || !base)
      return yield* error("EVIDENCE_DENIED", "The report snapshots are unavailable.");
    const events = yield* store.events(job.id);
    const tasks = yield* store.listTasks(job.id);
    const candidates = yield* store.listCandidates(job.id);
    const decisions = yield* store.listDecisions(job.id);
    const limitations = [
      "No review result certifies repository safety.",
      "M1 execution is limited to captured Node 24 source, image-owned Vitest 4.0.18 and test-file-only overlays; production variants and broader environments remain unavailable.",
      "Source capture retains pathname/no-follow limitations; broader saved symbolic-link capture needs a contained native adapter.",
      "Preparation source validation is not a general egress firewall. Runtime composition and live provider/native-account eligibility are separate integration gates.",
    ];
    const completed: { task: C.RoleTask; artifact: C.RoleArtifact; event: C.ReviewEvent }[] = [];
    for (const event of events) {
      if (event.type !== "task.completed" || event.payload.handler !== "information") continue;
      const task = tasks.find((task) => task.id === event.payload.taskId);
      const reference =
        typeof event.payload.artifactId === "string"
          ? Schema.decodeUnknownSync(C.ArtifactId)(event.payload.artifactId)
          : null;
      const artifact = reference ? yield* store.getArtifact(reference) : null;
      if (
        !task ||
        !artifact ||
        artifact.reviewId !== job.id ||
        artifact.snapshotId !== task.snapshotId ||
        artifact.kind !== "role-artifact" ||
        artifact.digest !== Result.digest(Result.canonicalJson(artifact.content))
      ) {
        limitations.push(
          "A completed role output is missing or does not match its stored task binding.",
        );
        continue;
      }
      const decoded = yield* Schema.decodeUnknownEffect(C.RoleArtifact)(artifact.content).pipe(
        Effect.result,
      );
      if (decoded._tag === "Failure") {
        limitations.push("A recorded role output has an invalid schema.");
        continue;
      }
      completed.push({ task, artifact: decoded.success, event });
    }
    const missingWork: string[] = [];
    for (const role of ["discovery", "reporting"] as const)
      if (!completed.some((item) => item.task.role === role))
        missingWork.push(`${role} output is missing`);
    const duplicateIds = events.flatMap((event) =>
      event.type === "candidate.grouped" && Array.isArray(event.payload.duplicateFindingIds)
        ? event.payload.duplicateFindingIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const primary = candidates.filter((candidate) => !duplicateIds.includes(candidate.id));
    const findings = primary.map((candidate) => {
      const decision = decisions.find((decision) => decision.findingId === candidate.id);
      const investigation = completed.find(
        (item) =>
          item.artifact.role === "investigation" && item.artifact.findingId === candidate.id,
      )?.artifact;
      const challenge = completed.find(
        (item) => item.artifact.role === "challenge" && item.artifact.findingId === candidate.id,
      )?.artifact;
      if (!investigation) missingWork.push(`investigation for ${candidate.id} is missing`);
      if (!challenge) missingWork.push(`challenge for ${candidate.id} is missing`);
      if (!decision) missingWork.push(`evidence decision for ${candidate.id} is missing`);
      const impact =
        investigation?.role === "investigation" ? (investigation.impactAssessment ?? null) : null;
      const group = events.find(
        (event) => event.type === "candidate.grouped" && event.payload.findingId === candidate.id,
      );
      return {
        candidate,
        decision: decision ?? null,
        potentialImpact: impact
          ? { ...impact, kind: "model estimate" }
          : { severity: "unknown", impact: null, kind: "unavailable" },
        semanticAssessment:
          challenge?.role === "challenge" ? (challenge.semanticAssessment ?? null) : null,
        groupedCandidateIds: group?.payload.duplicateFindingIds ?? [],
      };
    });
    const checks: C.JsonObject[] = [];
    for (const observation of yield* store.listObservations(job.id)) {
      const verified = yield* Evidence.verifyObservation(store, job, observation).pipe(
        Effect.result,
      );
      if (verified._tag === "Failure") {
        checks.push({
          observationId: observation.id,
          checkId: observation.request.checkId,
          verified: false,
          limitation: "Stored execution evidence is unavailable or invalid.",
        });
        continue;
      }
      const result = verified.success.result;
      checks.push(
        Schema.decodeUnknownSync(C.JsonObject)({
          observationId: observation.id,
          checkId: observation.request.checkId,
          taskId: result.taskId,
          snapshotId: result.snapshotId,
          resultArtifactId: observation.resultArtifactId,
          outcome: result.outcome,
          executionCompleteness: result.evidence,
          tests: result.tests,
          limits: result.limits,
          environment: result.environment,
          preparationPlan: result.preparationPlan,
          phases: [result.preparation, result.check].map((phase) =>
            phase
              ? {
                  phase: phase.phase,
                  termination: phase.termination,
                  exitCode: phase.exitCode,
                  stopped: phase.stopped,
                  completion: phase.integrity,
                  stdout: phase.stdout,
                  stderr: phase.stderr,
                  result: phase.result,
                }
              : null,
          ),
        }),
      );
    }
    for (const event of events.filter((event) => event.type === "check.requested"))
      if (!checks.some((check) => check.checkId === event.payload.checkId))
        checks.push({
          checkId: event.payload.checkId ?? null,
          verified: false,
          limitation: "A requested check has no completed observation.",
        });
    const discoveries = completed.flatMap((item) =>
      item.artifact.role === "discovery" ? [item.artifact] : [],
    );
    const reviewedPaths = [...new Set(discoveries.flatMap((artifact) => artifact.reviewedPaths))];
    const unreviewedPaths = [
      ...new Set([
        ...discoveries.flatMap((artifact) => artifact.unreviewedPaths),
        ...snapshot.files.map((file) => file.path).filter((path) => !reviewedPaths.includes(path)),
      ]),
    ];
    const output = sanitize(
      {
        version: 1,
        reviewId: job.id,
        state: job.state,
        mode: job.input.mode,
        repositoryId: job.input.repositoryId,
        snapshotId: job.snapshotId,
        baseSnapshotId: job.baseSnapshotId,
        baseCommit: base.headCommit,
        submittedCommit: snapshot.headCommit,
        profile: { id: job.profile.id, version: job.profile.version },
        routes: Object.entries(job.profile.routes).map(([role, route]) => ({
          role,
          connectionId: route.connectionId,
          model: route.model,
          fallback: route.fallback
            ? { connectionId: route.fallback.connectionId, model: route.fallback.model }
            : null,
        })),
        actualRoutes: tasks.map((task) => {
          const event = events.find(
            (event) =>
              ["task.completed", "task.limited"].includes(event.type) &&
              event.payload.taskId === task.id,
          );
          return {
            taskId: task.id,
            role: task.role,
            requestedConnectionId: task.route.connectionId,
            requestedModel: task.route.model,
            actualConnectionId: event?.payload.actualConnectionId ?? null,
            actualModel: event?.payload.actualModel ?? "unknown",
            usage: event?.payload.usage ?? null,
            remoteStop: event?.payload.remoteStop ?? "unknown",
          };
        }),
        executionConfiguration:
          events.find((event) => event.type === "execution.selected")?.payload.identity ?? null,
        requirementBindings: events
          .filter((event) => event.type === "requirement.bound")
          .map((event) => event.payload),
        requirements: job.input.requirements.map((ref) => {
          let expectation = ref.text;
          const binding = events.find(
            (event) =>
              event.type === "requirement.bound" &&
              event.payload.requirementId === ref.id &&
              typeof event.payload.path === "string",
          );
          try {
            if (binding && ref.digest === Result.digest(ref.text)) {
              const document = Policy.decodeRegisteredDocument(Buffer.from(ref.text));
              if (document.id === ref.id) expectation = document.expectation;
            }
          } catch {
            /* Manual expectations remain literal submitted text. */
          }
          return {
            id: ref.id,
            source: ref.source,
            revision: ref.revision,
            digest: ref.digest,
            expectation,
            text: ref.text,
          };
        }),
        limits: Store.effectiveLimits(job),
        requestCount: events.filter((event) => event.type === "model.request-reserved").length,
        repairAttempts: events.filter(
          (event) => event.type === "task.dispatch" && event.payload.purpose === "repair",
        ).length,
        scope: { reviewedPaths, unreviewedPaths, exclusions: job.input.exclusions },
        findings,
        checks,
        missingWork,
        cancellationReason: job.cancellationReason,
        narrative: completed.flatMap((item) =>
          item.artifact.role === "reporting" ? [item.artifact.narrative] : [],
        ),
        limitations: [
          ...limitations,
          ...events
            .filter((event) => /\.limited$/.test(event.type))
            .map(
              (event) =>
                `${event.type}: ${String(event.payload.code ?? "unavailable")}${event.payload.reason ? ` — ${String(event.payload.reason)}` : ""}`,
            ),
        ],
        safetyCertified: false,
      },
      [snapshot.root, base.root],
    );
    const json = Schema.decodeUnknownSync(C.JsonObject)(output);
    let content: string;
    if (format === "json") content = JSON.stringify(json, null, 2);
    else {
      const lines = [
        `# Review ${job.id}`,
        `State: ${job.state}. Profile: ${job.profile.id} v${job.profile.version}.`,
        `No review result certifies repository safety. This report does not certify repository safety.`,
        `Reviewed paths: ${reviewedPaths.length}; unreviewed paths: ${unreviewedPaths.length}.`,
        "",
        "## Findings",
      ];
      if (findings.length === 0)
        lines.push(
          "No findings were recorded. This does not establish that the repository is safe.",
        );
      const publicFindings = Array.isArray(json.findings) ? json.findings : [];
      for (const finding of publicFindings) {
        if (finding === null || typeof finding !== "object" || Array.isArray(finding)) continue;
        const candidate = finding.candidate as C.JsonObject;
        const decision = finding.decision as C.JsonObject | null;
        const impact = finding.potentialImpact as C.JsonObject;
        lines.push(
          `### ${String(candidate.claim)}`,
          `${String(candidate.path)}:${String(candidate.line)}`,
          `Evidence: ${String(decision?.evidenceState ?? "Inconclusive")}.`,
          `Estimated potential impact: ${String(impact.severity)}${impact.impact ? ` — ${String(impact.impact)}` : " (assessment unavailable)"}.`,
          `Conditions: ${String(candidate.conditions)}. Expected: ${String(candidate.expected)}.`,
          ...(Array.isArray(decision?.limitations) ? decision.limitations.map(String) : []),
          "",
        );
        const assessment = finding.semanticAssessment as C.JsonObject | null;
        const controls = assessment?.controls as C.JsonObject | undefined;
        if (controls) {
          for (const kind of ["positive", "negative"]) {
            const control = controls[kind] as C.JsonObject;
            lines.push(
              `Control meaning (model judgment), ${kind}: ${String(control.name)}. Expected: ${String(control.expected)}. Inputs: ${String(control.inputs)}. Setup: ${String(control.setup)}.`,
            );
          }
          lines.push("");
        }
      }
      lines.push(
        "## Checks",
        ...checks.map(
          (check) =>
            `- ${String(check.checkId)}: ${String(check.outcome ?? "unavailable")} (${String(check.executionCompleteness ?? "inconclusive")}).`,
        ),
        "",
        "## Routes and configuration",
        ...Object.entries(job.profile.routes).map(
          ([role, route]) => `- ${role}: ${route.connectionId}, requested model ${route.model}.`,
        ),
        ...(json.actualRoutes as C.JsonObject[]).map(
          (route) =>
            `- ${String(route.role)} task ${String(route.taskId)}: observed model ${String(route.actualModel)}, connection ${String(route.actualConnectionId ?? "unknown")}, stop ${String(route.remoteStop)}.`,
        ),
        `Execution configuration: ${String(json.executionConfiguration ?? "unavailable")}.`,
        `Model requests: ${String(json.requestCount)}; repairs: ${String(json.repairAttempts)}.`,
        "",
        "## Missing work",
        ...(missingWork.length ? missingWork.map((item) => `- ${item}`) : ["None recorded."]),
        "",
        "## Limits",
        ...(json.limitations as string[]).map((limit) => `- ${limit}`),
      );
      content = sanitize(lines.join("\n"), [snapshot.root, base.root]) as string;
    }
    return {
      format,
      mediaType: format === "json" ? "application/json" : "text/markdown",
      filename: `review-${job.id.replace(/[^A-Za-z0-9_.-]/g, "_")}.${format === "json" ? "json" : "md"}`,
      content,
    };
  });
  return ReportRenderer.of({ render });
});
export const layer = Layer.effect(ReportRenderer, make);
