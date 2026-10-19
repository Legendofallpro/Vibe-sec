import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import { EnvironmentAuthenticatedPrincipal } from "../../../../packages/contracts/src/environmentHttp.ts";
import { AuthSessionId } from "../../../../packages/contracts/src/baseSchemas.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Capabilities from "./ReviewCapabilityService.ts";
import * as Store from "./ReviewCapabilityStore.ts";
import * as Authority from "./ReviewAuthority.ts";
const decodeConnectionId = Schema.decodeUnknownSync(
  Configuration.ResponsesConnectionConfiguration.fields.id,
);
const decodeRecord = Schema.decodeUnknownSync(C.CapabilityRecord);
const connection = Schema.decodeUnknownSync(Configuration.ResponsesConnectionConfiguration)({
  id: "saved",
  identity: "revision-one",
  label: "Private label",
  kind: "openai-responses",
  endpoint: "https://private-endpoint.invalid/responses",
});
it.effect(
  "only latest complete retained live evidence validates; development rows keep provenance only",
  () =>
    Effect.gen(function* () {
      const key = yield* Key.deriveKey(connection, "exact-model", "discovery");
      const declared = Key.declaration(connection);
      const row = (
        id: string,
        source: C.CapabilityRecord["source"],
        outcome: C.CapabilityRecord["outcome"],
        time: string,
        observed = declared.advertised,
      ): C.CapabilityRecord => ({
        id,
        key,
        source,
        outcome,
        recordedAt: `2026-10-18T00:00:${time}.000Z`,
        advertised: declared.advertised,
        observed,
        limitations: [],
        evidenceArtifactIds:
          source === "live" && outcome === "passed"
            ? decodeRecord({
                id,
                key,
                source: "live",
                outcome: "passed",
                recordedAt: "2026-10-18T00:00:00.000Z",
                advertised: declared.advertised,
                observed: declared.advertised,
                limitations: [],
                evidenceArtifactIds: ["retained-artifact"],
              }).evidenceArtifactIds
            : [],
      });
      expect(Capabilities.project(key, declared, [])).toMatchObject({
        status: "unverified",
        checkedAt: null,
        observed: [],
        records: [],
        recordIds: [],
      });
      const synthetic = row("synthetic", "synthetic", "passed", "05");
      const documentation = row("documentation", "documentation", "declared", "06", []);
      const development = Capabilities.project(key, declared, [synthetic, documentation]);
      expect(development).toMatchObject({
        status: "unverified",
        checkedAt: null,
        observed: [],
        recordIds: ["synthetic", "documentation"],
      });
      expect(development.records).toContainEqual({
        id: "synthetic",
        source: "synthetic",
        outcome: "passed",
        recordedAt: synthetic.recordedAt,
      });
      const pass = row("live-pass", "live", "passed", "01");
      expect(Capabilities.project(key, declared, [documentation, synthetic, pass])).toMatchObject({
        status: "validated",
        checkedAt: pass.recordedAt,
        observed: declared.advertised,
      });
      const failed = row("live-failed", "live", "failed", "02", ["four-review-tools-v1"]);
      expect(Capabilities.project(key, declared, [synthetic, failed, pass])).toMatchObject({
        status: "failed",
        checkedAt: null,
        observed: ["four-review-tools-v1"],
      });
      const unsupported = row("live-unsupported", "live", "unsupported", "03", []);
      expect(Capabilities.project(key, declared, [pass, unsupported, failed])).toMatchObject({
        status: "unsupported",
        checkedAt: null,
        observed: [],
      });
      for (const incomplete of [
        { ...pass, observed: ["four-review-tools-v1"] },
        { ...pass, evidenceArtifactIds: [] },
      ] satisfies C.CapabilityRecord[]) {
        const value = Capabilities.project(key, declared, [incomplete]);
        expect(value).toMatchObject({ status: "unverified", observed: [], checkedAt: null });
        expect(value.limitations).toContain("capability-evidence-incomplete");
      }
      expect(
        Capabilities.project(key, declared, [
          pass,
          { ...failed, recordedAt: pass.recordedAt, id: "z-failed" },
        ]).status,
      ).toBe("failed");
      expect(JSON.stringify(development)).not.toMatch(
        /private-endpoint|Private label|configurationIdentity|endpointDigest|evidenceArtifactIds/,
      );
    }),
);
it.effect(
  "saved inspection includes retired metadata, limits history and public inspection guards owner first",
  () =>
    Effect.gen(function* () {
      const key = yield* Key.deriveKey(connection, "m", "discovery");
      let reads = 0;
      let tooMany = false;
      const fixture = Capabilities.layer.pipe(
        Layer.provide(
          Layer.mock(Configuration.ReviewConfigurationStore)({
            getConnection: (id) => {
              reads++;
              return Effect.succeed(
                id === connection.id ? { value: connection, retired: true } : null,
              );
            },
          }),
        ),
        Layer.provide(
          Layer.succeed(Store.ReviewCapabilityStore, {
            bindAttempt: () => Effect.die("No bind"),
            getAttemptBinding: () => Effect.die("No historical read"),
            appendEvidence: () => Effect.die("No append"),
            listForKey: (digest) => {
              expect(digest).toBe(Key.keyDigest(key));
              return Effect.succeed(
                tooMany
                  ? Array.from(
                      { length: 513 },
                      (_, i) =>
                        ({
                          id: `r-${i}`,
                          key,
                          recordedAt: "2026-10-18T00:00:00.000Z",
                          source: "synthetic",
                          outcome: "failed",
                          advertised: [],
                          observed: [],
                          limitations: [],
                          evidenceArtifactIds: [],
                        }) as C.CapabilityRecord,
                    )
                  : [],
              );
            },
          }),
        ),
        Layer.provide(
          Layer.mock(Authority.ReviewAuthority)({
            owner: () => Effect.die("Public inspection must invoke owner authority"),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* Capabilities.ReviewCapabilityService;
        expect(yield* service.inspectSaved(connection.id, "m", "discovery")).toMatchObject({
          status: "unverified",
          checkedAt: null,
        });
        expect(
          (yield* Effect.flip(
            service.inspectSaved(decodeConnectionId("private-missing-canary"), "m", "discovery"),
          )).code,
        ).toBe("CONNECTION_UNAVAILABLE");
        tooMany = true;
        expect(
          (yield* Effect.flip(service.inspectSaved(connection.id, "m", "discovery"))).code,
        ).toBe("CAPABILITY_LIMIT");
        const before = reads;
        const denied = yield* Effect.exit(
          service.inspect(connection.id, "m", "discovery").pipe(
            Effect.provideService(EnvironmentAuthenticatedPrincipal, {
              sessionId: AuthSessionId.make("restricted"),
              subject: "owner",
              method: "bearer-access-token",
              scopes: new Set<never>(),
            }),
          ),
        );
        expect(denied._tag).toBe("Failure");
        expect(reads).toBe(before);
      }).pipe(Effect.provide(fixture));
    }),
);
