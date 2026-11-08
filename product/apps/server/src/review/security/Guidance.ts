import * as NodeURL from "node:url";
import * as C from "@t3tools/contracts";
import { Context, Effect, FileSystem, Layer, Schema } from "effect";

const entry = Schema.Struct({
  id: C.TrimmedNonEmptyString,
  file: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*\.md$/)),
  attackClasses: Schema.Array(C.AttackClass),
  boundaryKinds: Schema.Array(C.TrimmedNonEmptyString),
});
export interface ObservedBoundary {
  readonly attackClass: string;
  readonly boundaryKind: string;
}
export interface SelectedGuidance {
  readonly id: string;
  readonly text: string;
}
const rejected = () =>
  new C.ReviewError({
    code: "SECURITY_GUIDANCE_INVALID",
    message: "Bundled security guidance is unavailable or exceeds its limit.",
    field: null,
    retry: "none",
  });
export class Guidance extends Context.Service<
  Guidance,
  {
    readonly select: (
      observed: ReadonlyArray<ObservedBoundary>,
    ) => Effect.Effect<ReadonlyArray<SelectedGuidance>, C.ReviewError>;
  }
>()("t3/review/security/Guidance") {}

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(entry)), {
  onExcessProperty: "error",
});
const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  // The root and manifest come exclusively from the installed product, never from a snapshot.
  const root = new URL("./guidance/", import.meta.url);
  const read = Effect.fnUntraced(function* (file: string) {
    const path = NodeURL.fileURLToPath(new URL(file, root));
    if (Number((yield* fs.stat(path)).size) > 65536) return yield* rejected();
    const text = yield* fs.readFileString(path);
    if (Buffer.byteLength(text) > 65536) return yield* rejected();
    return text;
  });
  return Guidance.of({
    select: (observed) =>
      Effect.gen(function* () {
        const manifest = yield* decodeManifest(yield* read("manifest.json"));
        if (
          new Set(manifest.map((entry) => entry.id)).size !== manifest.length ||
          manifest.filter((entry) => entry.id === "method" && entry.file === "method.md").length !==
            1
        )
          return yield* rejected();
        const selected: SelectedGuidance[] = [];
        let bytes = 0;
        for (const entry of manifest) {
          if (
            entry.id !== "method" &&
            !observed.some(
              (boundary) =>
                entry.attackClasses.includes(boundary.attackClass as C.AttackClass) &&
                entry.boundaryKinds.includes(boundary.boundaryKind),
            )
          )
            continue;
          const text = yield* read(entry.file);
          bytes += Buffer.byteLength(text);
          if (bytes > 65536) return yield* rejected();
          selected.push({ id: entry.id, text });
        }
        return selected;
      }).pipe(Effect.mapError(rejected)),
  });
});
export const layer = Layer.effect(Guidance, make);
