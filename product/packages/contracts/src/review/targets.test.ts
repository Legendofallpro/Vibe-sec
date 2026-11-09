import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Targets from "./targets.ts";

const decode = Schema.decodeUnknownSync(Targets.TargetProfileRegistration, {
  onExcessProperty: "error",
});
const registration = {
  repositoryId: "repo",
  port: 3000,
  seedDigest: `sha256:${"a".repeat(64)}`,
  profile: {
    id: "http",
    startCommandId: "start",
    resetCommandId: "reset",
    readinessPath: "/ready",
    accountRefs: ["alice"],
    rules: [
      {
        actorId: "alice",
        resourceId: "note",
        method: "GET",
        path: "/notes/1",
        expectedStatus: 403,
        bodyCondition: null,
      },
    ],
  },
};
describe("target settings contracts", () => {
  it("preserves repository identity, registered references and access rules", () => {
    expect(decode(registration)).toEqual(registration);
  });
  it("rejects shell commands, malformed ids, credential values and unknown fields", () => {
    for (const id of ["", "bad id", "node app.js", "start;reset", "x".repeat(129)]) {
      expect(() => decode({ ...registration, profile: { ...registration.profile, id } })).toThrow();
      expect(() =>
        decode({ ...registration, profile: { ...registration.profile, startCommandId: id } }),
      ).toThrow();
      expect(() =>
        decode({ ...registration, profile: { ...registration.profile, resetCommandId: id } }),
      ).toThrow();
    }
    expect(() => decode({ ...registration, secret: "must-not-be-stored" })).toThrow();
    expect(() =>
      decode({
        ...registration,
        profile: { ...registration.profile, credentials: { alice: "must-not-be-stored" } },
      }),
    ).toThrow();
  });
  it("rejects external and traversing paths and out-of-bounds settings", () => {
    for (const readinessPath of ["//other.test", "https://other.test", "/../private", "/x/./y"])
      expect(() =>
        decode({ ...registration, profile: { ...registration.profile, readinessPath } }),
      ).toThrow();
    for (const port of [80, 65536, 3000.5])
      expect(() => decode({ ...registration, port })).toThrow();
    expect(() => decode({ ...registration, seedDigest: "unknown" })).toThrow();
  });
});
