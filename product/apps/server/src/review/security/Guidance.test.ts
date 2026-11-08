import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Guidance from "./Guidance.ts";

const select = (observed: ReadonlyArray<Guidance.ObservedBoundary>) =>
  Effect.gen(function* () {
    const guidance = yield* Guidance.Guidance;
    return yield* guidance.select(observed);
  }).pipe(Effect.provide(Guidance.layer), Effect.provide(NodeServices.layer));

const ids = (entries: ReadonlyArray<Guidance.SelectedGuidance>) => entries.map((entry) => entry.id);
const bytes = (entries: ReadonlyArray<Guidance.SelectedGuidance>) =>
  entries.reduce((total, entry) => total + Buffer.byteLength(entry.text), 0);

it.effect("authorization_guidance_loads_and_is_selected_for_access_boundaries", () =>
  Effect.gen(function* () {
    const entries = yield* select([{ attackClass: "authorization", boundaryKind: "route" }]);
    expect(ids(entries)).toEqual(["method", "authorization"]);
    expect(entries[1]?.text).toContain("role");
    expect(entries[1]?.text).toContain("owner");
  }),
);

it.effect("data_isolation_guidance_loads_and_is_selected_for_tenant_boundaries", () =>
  Effect.gen(function* () {
    const entries = yield* select([
      { attackClass: "tenant_isolation", boundaryKind: "tenant" },
      { attackClass: "object_ownership", boundaryKind: "object" },
    ]);
    expect(ids(entries)).toEqual(["method", "data-isolation"]);
    expect(entries[1]?.text).toContain("tenant");
    expect(entries[1]?.text).toContain("delete");
  }),
);

it.effect("guidance_is_not_selected_for_unrelated_boundaries", () =>
  Effect.gen(function* () {
    const unrelatedClass = yield* select([
      { attackClass: "authorization", boundaryKind: "filesystem" },
    ]);
    expect(ids(unrelatedClass)).toEqual(["method"]);
    const unrelatedBoundary = yield* select([
      { attackClass: "tenant_isolation", boundaryKind: "queue" },
    ]);
    expect(ids(unrelatedBoundary)).toEqual(["method"]);
    const authenticationOnTenantBoundary = yield* select([
      { attackClass: "authentication", boundaryKind: "tenant" },
    ]);
    expect(ids(authenticationOnTenantBoundary)).toEqual(["method"]);
  }),
);

it.effect("bundled_guidance_stays_within_loader_limits", () =>
  Effect.gen(function* () {
    const entries = yield* select([
      { attackClass: "authentication", boundaryKind: "route" },
      { attackClass: "tenant_isolation", boundaryKind: "tenant" },
    ]);
    expect(ids(entries)).toEqual(["method", "authorization", "data-isolation"]);
    expect(bytes(entries)).toBeLessThanOrEqual(65536);
    for (const entry of entries) expect(Buffer.byteLength(entry.text)).toBeLessThanOrEqual(65536);
  }),
);

it.effect("guidance_uses_backend_evidence_states_without_upstream_status_labels", () =>
  Effect.gen(function* () {
    const entries = yield* select([
      { attackClass: "authorization", boundaryKind: "route" },
      { attackClass: "tenant_isolation", boundaryKind: "tenant" },
    ]);
    for (const entry of entries) {
      expect(entry.text).not.toMatch(/\b(confirmed|needs_validation|rejected)\b/i);
      expect(entry.text).not.toMatch(
        /ATTACK-CLASSES|SKILL\.md|sub-?agents?|coverage-ledger|run-metadata|audit directory/i,
      );
      expect(entry.text).toMatch(/proposal/i);
      expect(entry.text).toMatch(/observation/i);
      expect(entry.text).toMatch(/secure/i);
    }
  }),
);
