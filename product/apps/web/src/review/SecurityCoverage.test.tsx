// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { SecurityCoverage } from "./SecurityCoverage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const coverage = Schema.decodeUnknownSync(C.SecurityCoverageView)({
  schemaVersion: 1,
  reviewId: "review-coverage",
  method: "adapted",
  methodStatement: C.adaptedSecurityMethodStatement,
  investigatedStatement: C.investigatedSecurityCoverageStatement,
  unexaminedAttackClasses: ["resource_exhaustion", "injection"],
  closedReason: "budget_exhausted",
  units: [
    {
      id: "unit-blocked",
      surface: "PATCH /notes/:id",
      boundary: "route",
      subsystem: "notes",
      attackClass: "object_ownership",
      disposition: "blocked",
      blockers: ["An ownership control is unavailable."],
      remainingWork: ["Inspect the owner lookup."],
    },
    {
      id: "unit-investigated",
      surface: "GET /admin",
      boundary: "access_path",
      subsystem: "admin",
      attackClass: "authorization",
      disposition: "investigated",
      blockers: [],
      remainingWork: [],
    },
    {
      id: "unit-unfinished",
      surface: "POST /tenants",
      boundary: "tenant",
      subsystem: "tenants",
      attackClass: "tenant_isolation",
      disposition: "unfinished",
      blockers: ["The review budget was exhausted."],
      remainingWork: ["Check the tenant selector."],
    },
  ],
});

it("groups coverage units by disposition and keeps blockers and remaining work visible", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SecurityCoverage coverage={coverage} />));
    expect(Array.from(container.querySelectorAll("h4"), (heading) => heading.textContent)).toEqual([
      "Blocked (1)",
      "Unfinished (1)",
      "Investigated (1)",
    ]);
    expect(container.textContent).toContain("PATCH /notes/:id");
    expect(container.textContent).toContain("An ownership control is unavailable.");
    expect(container.textContent).toContain("Inspect the owner lookup.");
    expect(container.textContent).toContain("POST /tenants");
    expect(container.textContent).toContain("Check the tenant selector.");
    expect(container.textContent).toContain("GET /admin");
  } finally {
    await act(async () => root.unmount());
  }
});

it("investigated is stated as recorded work, with the adapted method and unexamined scope", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SecurityCoverage coverage={coverage} />));
    expect(container.textContent).toContain("does not mean the code is secure");
    expect(container.textContent).toContain("not upstream-conformant");
    expect(container.textContent).toContain(C.AdaptedSecurityMethodRevision);
    expect(container.textContent).toContain("Unexamined attack classes:");
    expect(container.textContent).toContain("resource exhaustion");
    expect(container.textContent).toContain("injection");
    expect(container.textContent).not.toContain("Investigated (1) (secure)");
  } finally {
    await act(async () => root.unmount());
  }
});
