/** Opt-in file acquisition only. Physical scanner execution remains in the qualification suites. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/hostProcess";
import { Effect, FileSystem, Schema } from "effect";
import * as Execution from "../ReviewConfigurationStore.ts";
import * as Physical from "../testkit/PhysicalPreparationRig.ts";
import * as Configuration from "./PreparationConfiguration.ts";
import * as Registry from "./HostPreparationRegistry.ts";
import * as Rules from "./StandaloneSecretRules.ts";
import { preparationDigests } from "./SecretPreparationStore.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const live = it.live.skipIf(process.env.SECRET_PREPARATION_LIVE !== "1");
const execution = Schema.decodeSync(Execution.ReviewExecutionConfigurationV2)({
  id: "physical-registry-execution",
  runtime: null,
  preparation: { registry: "", commands: [] },
  scripts: false,
  schemaVersion: 2,
  secretPreparation: {
    mode: "trusted-static-host-v1",
    installationId: "gitleaks-8-30-1-darwin-arm64",
    rulesId: "source-review-secret-patterns-v1",
    modelInputPolicy: "closed-model-text-v1",
    trustAcknowledgement: {
      contractId: "trusted-host-secret-preparation-v1",
      contractDigest: Configuration.trustedHostPreparationContractDigest,
    },
  },
});

live("real readonly manifest exposes the measured pair through the production registry layer", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // This helper only supplies real temporary locations. The registry must acquire
      // and validate them itself; no declaration or fake filesystem is injected.
      const locations = yield* Physical.declaration(Rules.sourceReviewSecretPatterns);
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const path = `${directory}/manifest.json`;
      yield* fs.writeFileString(
        path,
        encodeJson({
          schemaVersion: 1,
          catalogPairId: "gitleaks-8-30-1-darwin-arm64-source-review-v1",
          executablePath: locations.installation.executable.path,
          rulesPath: locations.rules.rules.path,
          emptyIgnorePath: locations.rules.emptyIgnore.path,
        }),
        { flag: "wx", mode: 0o400 },
      );
      yield* Effect.gen(function* () {
        const service = yield* Configuration.PreparationConfiguration;
        const declarations = yield* service.declarations();
        expect(declarations).toHaveLength(1);
        expect(declarations[0]).toMatchObject({
          installation: {
            id: "gitleaks-8-30-1-darwin-arm64",
            actualVersion: "8.30.1",
            platform: "darwin",
            architecture: "arm64",
            qualificationEvidenceId: "gitleaks-8-30-1-darwin-arm64-source-v1-20261022",
            executable: {
              sha256: "ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f",
              sizeBytes: 21324882,
            },
          },
          rules: {
            id: "source-review-secret-patterns-v1",
            qualificationEvidenceId: "gitleaks-8-30-1-darwin-arm64-source-v1-20261022",
            rules: {
              sha256: "c40ce43eb446462874b0309bba9aa3114e8fbb89fe4f5f4422fbfa652d685e94",
              sizeBytes: 1407,
            },
          },
        });
        const resolved = yield* service.resolve(execution);
        expect(resolved.availability.state).toBe("qualified-host");
        expect(resolved).toMatchObject(preparationDigests(execution));
        expect(Object.isFrozen(declarations)).toBe(true);
        expect(Object.isFrozen(declarations[0]?.rules.descriptors[0]?.keywords)).toBe(true);
        expect(Object.isFrozen(resolved.selection)).toBe(true);
        for (const selection of [
          { ...execution.secretPreparation, installationId: "other-installation" },
          { ...execution.secretPreparation, rulesId: "other-rules" },
          {
            ...execution.secretPreparation,
            trustAcknowledgement: {
              contractId: "trusted-host-secret-preparation-v1",
              contractDigest: "0".repeat(64),
            },
          },
          {
            ...execution.secretPreparation,
            trustAcknowledgement: {
              contractId: "outdated-trust-contract",
              contractDigest: Configuration.trustedHostPreparationContractDigest,
            },
          },
        ]) {
          const mismatched = yield* service.resolve({
            ...execution,
            secretPreparation: selection as typeof execution.secretPreparation,
          });
          expect(mismatched.availability).toEqual({
            state: "unavailable",
            reason: "scanner-unavailable",
          });
        }
        // Removing the manifest proves settings and resolve use the startup snapshot.
        yield* fs.remove(path);
        yield* fs.remove(locations.rules.rules.path);
        yield* fs.remove(locations.rules.emptyIgnore.path);
        expect(yield* service.declarations()).toEqual(declarations);
        expect(yield* service.resolve(execution)).toEqual(resolved);
      }).pipe(
        Effect.provide(Registry.layer),
        Effect.provideService(HostProcess.HostProcessEnvironment, {
          T3CODE_REVIEW_PREPARATION_MANIFEST: path,
        }),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
