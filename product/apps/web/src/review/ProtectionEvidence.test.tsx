// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { ProtectionEvidence } from "./ProtectionEvidence";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const decode = Schema.decodeUnknownSync(C.ProtectionAssessment);
const assessment = (kind: C.ProtectionKind) =>
  decode({
    kind,
    scenario: "cancels another patient booking",
    requirementIds: ["R1"],
    observationIds: ["observation-1", "observation-2"],
    interventionArtifactIds: ["test-intervention-1"],
    limitations: [
      "One small observed intervention is not a claim of global minimality.",
      "Setup and meaning remain fallible model interpretations.",
    ],
  });

const render = async (kind: C.ProtectionKind) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<ProtectionEvidence protection={assessment(kind)} />));
  return {
    text: container.textContent ?? "",
    container,
    unmount: () => act(async () => root.unmount()),
  };
};

it("current_defect_wording_distinguishes_a_present_defect", async () => {
  const view = await render("current_defect");
  try {
    expect(view.text).toContain("Current defect");
    expect(view.text).toContain("submitted production code");
    expect(view.text).not.toContain("Protection-only loss");
    expect(view.text).not.toContain("Inconclusive");
  } finally {
    await view.unmount();
  }
});

it("protection_only_wording_distinguishes_lost_test_protection", async () => {
  const view = await render("protection_only");
  try {
    expect(view.text).toContain("Protection-only loss");
    expect(view.text).toContain("violating production variant");
    expect(view.text).not.toContain("Current defect");
    expect(view.text).not.toContain("Inconclusive");
  } finally {
    await view.unmount();
  }
});

it("inconclusive_wording_refuses_to_claim_retained_protection", async () => {
  const view = await render("inconclusive");
  try {
    expect(view.text).toContain("Inconclusive");
    expect(view.text).toContain("not evidence that protection was retained");
    expect(view.text).not.toContain("Current defect");
    expect(view.text).not.toContain("Protection-only loss");
  } finally {
    await view.unmount();
  }
});

it("shows the scenario, linked observations, intervention artifacts and limitations", async () => {
  const view = await render("protection_only");
  try {
    expect(view.text).toContain("cancels another patient booking");
    expect(view.text).toContain("observation-1");
    expect(view.text).toContain("observation-2");
    expect(view.text).toContain("test-intervention-1");
    expect(view.text).toContain("Setup and meaning remain fallible model interpretations.");
    expect(view.text).toContain("not a global minimality proof");
  } finally {
    await view.unmount();
  }
});
