import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/hostProcess";
import { Effect, FileSystem, Schema } from "effect";
import * as ProviderReview from "../orchestration-v2/ProviderReview.ts";
import * as Registry from "./ReviewQualificationRegistry.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const roles = ["discovery", "investigation", "challenge", "reporting"] as const;
const entry = (role: C.ReviewRole) => ({
  driver: "opencode",
  runtimeVersion: "2.2.6",
  model: "opencode-go/deepseek-v4.1-flash",
  role,
  profileId: "opencode-2-review-v1",
  evidenceId: `evidence-${role}`,
});
const manifest = () => ({
  schemaVersion: 1,
  qualifications: roles.map(entry),
});
const expected = roles.map((role) => ({
  ...entry(role),
  driver: C.ProviderDriverKind.make("opencode"),
  profileId: C.ReviewConfigurationId.make("opencode-2-review-v1"),
  evidenceId: C.ReviewConfigurationId.make(`evidence-${role}`),
}));
const fromManifest = (path?: string) =>
  ProviderReview.ReviewQualifications.pipe(
    Effect.provide(Registry.layer),
    Effect.provideService(
      HostProcess.HostProcessEnvironment,
      path === undefined ? {} : { T3CODE_REVIEW_QUALIFICATION_MANIFEST: path },
    ),
  );

it.effect("a valid manifest yields exactly its declaration entries", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const path = `${directory}/manifest.json`;
      yield* fs.writeFileString(path, encodeJson(manifest()), { flag: "wx", mode: 0o400 });
      expect(yield* fromManifest(path)).toEqual(expected);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a missing manifest opt-in stays empty without filesystem access", () =>
  fromManifest().pipe(
    Effect.provide(
      FileSystem.layerNoop({
        readLink: () => Effect.die("Absent opt-in must not access the filesystem"),
        stat: () => Effect.die("Absent opt-in must not access the filesystem"),
        open: () => Effect.die("Absent opt-in must not access the filesystem"),
      }),
    ),
  ),
);

it.effect.each([
  { label: "writable file", mode: 0o600 },
  { label: "readonly file", mode: 0o400 },
] as const)("$label is read only when it is a regular readonly file", ({ mode }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const path = `${directory}/manifest.json`;
      yield* fs.writeFileString(path, encodeJson(manifest()), { flag: "wx", mode });
      expect(yield* fromManifest(path)).toEqual(mode === 0o600 ? [] : expected);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a symlinked manifest yields no qualifications", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const target = `${directory}/target.json`;
      const path = `${directory}/manifest.json`;
      yield* fs.writeFileString(target, encodeJson(manifest()), { flag: "wx", mode: 0o400 });
      yield* fs.symlink(target, path);
      expect(yield* fromManifest(path)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  {
    label: "unknown field",
    content: encodeJson({ ...manifest(), note: "private-content" }),
  },
  {
    label: "oversized manifest",
    content: " ".repeat(16385),
  },
  {
    label: "unaudited runtime version",
    content: encodeJson({
      schemaVersion: 1,
      qualifications: [{ ...entry("discovery"), runtimeVersion: "2.2.5" }],
    }),
  },
  {
    label: "unsupported schema",
    content: encodeJson({ ...manifest(), schemaVersion: 2 }),
  },
  {
    label: "malformed JSON",
    content: "{untrusted-private-input",
  },
])("$label yields no qualifications", ({ content }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const path = `${directory}/manifest.json`;
      yield* fs.writeFileString(path, content, { flag: "wx", mode: 0o400 });
      expect(yield* fromManifest(path)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
