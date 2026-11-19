// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { DeepSecuritySettingsOption, DeepSecurityStatus } from "./DeepSecurityStatus";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const decodeView = Schema.decodeSync(C.DeepSecurityJobView);
const decodeHandoff = Schema.decodeSync(C.DeepSecurityHandoff);
const decodeRequirement = Schema.decodeSync(C.DeepSecurityRequirement);
const decodeSettingsStatus = Schema.decodeSync(C.DeepSecuritySettingsStatus);
type JobAttempt = C.DeepSecurityJobView["attempts"][number];
const attempt = (
  attemptId: string,
  state: C.DeepSecurityAttemptState,
  capacityReleased = state === "completed",
): JobAttempt => ({
  attemptId: C.DeepSecurityAttemptId.make(attemptId),
  phase: "running",
  state,
  capacityReleased,
  startedAt: 1,
});
const view = (
  attempts: ReadonlyArray<JobAttempt>,
  availability: C.DeepSecurityAvailability = "ready",
  handoffs: ReadonlyArray<C.DeepSecurityHandoff> = [],
  unmetRequirements: ReadonlyArray<C.DeepSecurityRequirement> = [],
) => decodeView({ reviewId: "review-1", availability, attempts, handoffs, unmetRequirements });

const render = async (value: C.DeepSecurityJobView) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<DeepSecurityStatus view={value} />));
  return {
    container,
    dispose: () => act(async () => root.unmount()),
  };
};

it("shows every attempt state separately from the source review", async () => {
  const states: ReadonlyArray<C.DeepSecurityAttemptState> = [
    "waiting",
    "uncertain start",
    "running",
    "partial",
    "cancelled",
    "unresolved cleanup",
    "completed",
  ];
  const rendered = await render(view(states.map((state, index) => attempt(`a${index}`, state))));
  try {
    for (const state of states) expect(rendered.container.textContent).toContain(state);
    expect(rendered.container.textContent).toContain(
      "The source review state is shown separately from this optional deep security stage.",
    );
  } finally {
    await rendered.dispose();
  }
});

it("incomplete_selected_stage_keeps_review_partial", async () => {
  const partial = await render(view([attempt("a1", "unresolved cleanup")]));
  try {
    expect(partial.container.textContent).toContain(
      "A selected deep security stage is incomplete; the review remains partial",
    );
  } finally {
    await partial.dispose();
  }
  const complete = await render(view([attempt("a1", "completed")]));
  try {
    expect(complete.container.textContent).not.toContain("review remains partial");
  } finally {
    await complete.dispose();
  }
});

it("disabled is stated plainly and renders no controls", async () => {
  const rendered = await render(view([], "disabled"));
  try {
    expect(rendered.container.textContent).toContain("Deep security testing is off");
    expect(rendered.container.textContent).toContain("no controls are shown");
    expect(rendered.container.querySelector("button,input,select")).toBeNull();
  } finally {
    await rendered.dispose();
  }
});

it("lists the server-derived reasons and keeps ordinary review available", async () => {
  const requirements = [
    decodeRequirement({
      code: "image-unpinned",
      message: "The deep security service image is not pinned to a digest.",
    }),
    decodeRequirement({
      code: "cleanup-unproven",
      message: "Owned sandbox cleanup has not been proven.",
    }),
  ];
  const rendered = await render(view([], "unavailable", [], requirements));
  try {
    expect(rendered.container.textContent).toContain(
      "The deep security service image is not pinned to a digest.",
    );
    expect(rendered.container.textContent).toContain("Owned sandbox cleanup has not been proven.");
    expect(rendered.container.textContent).toContain("image-unpinned");
    expect(rendered.container.textContent).toContain(
      "Ordinary source review remains available without deep security testing.",
    );
  } finally {
    await rendered.dispose();
  }
});

it("keeps the settings option non-selectable while a requirement is unmet", async () => {
  const status = decodeSettingsStatus({
    enabled: true,
    baseUrl: "http://deep.test:8080",
    credential: "stored",
    ready: false,
    qualificationReason: "protocol-unqualified",
    appliesOn: "restart",
    unmetRequirements: [
      {
        code: "model-route-missing",
        message: "No model route is configured for the deep security worker.",
      },
      {
        code: "runtime-unqualified",
        message: "The PentAGI runtime is not installed and qualified.",
      },
    ],
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<DeepSecuritySettingsOption status={status} />));
  try {
    expect(container.textContent).toContain(
      "No model route is configured for the deep security worker.",
    );
    expect(container.textContent).toContain("The PentAGI runtime is not installed and qualified.");
    expect(container.textContent).toContain("Ordinary source review, findings");
    const control = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(control?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it("labels recorded leads as unverified and not findings", async () => {
  const handoff = decodeHandoff({
    version: 1,
    attemptId: "a1",
    outcome: "leads",
    activeState: "Inconclusive",
    leads: [
      {
        kind: "deep-security-lead",
        claim: "GET /notes/42 as bob returned alice's note",
        endpoint: "/notes/42",
        method: "GET",
        actor: "bob",
        excerptDigest: `sha256:${"a".repeat(64)}`,
        status: "unverified",
      },
    ],
    limitations: ["AGENT_AUTHORED", "REPLAY_REQUIRED"],
    observationIds: ["obs-1"],
    artifactId: "deep-security-leads-a1",
  });
  const rendered = await render(view([attempt("a1", "completed")], "ready", [handoff]));
  try {
    expect(rendered.container.textContent).toContain(
      "Unverified lead (agent-authored, not a finding)",
    );
    expect(rendered.container.textContent).toContain("GET /notes/42 as bob returned alice's note");
  } finally {
    await rendered.dispose();
  }
});
