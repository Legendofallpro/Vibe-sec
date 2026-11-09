// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { TargetProfileSettings } from "./TargetProfileSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it("lists profiles and access rules with masked credential references", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const profile = {
    repositoryId: "repo",
    port: 3000,
    seedDigest: `sha256:${"a".repeat(64)}`,
    profile: {
      id: "http",
      startCommandId: "start",
      resetCommandId: "reset",
      readinessPath: "/ready",
      accountRefs: ["private-account-reference"],
      rules: [
        {
          actorId: "alice",
          resourceId: "note",
          method: "GET" as const,
          path: "/note",
          expectedStatus: 403,
          bodyCondition: null,
        },
      ],
    },
  };
  try {
    await act(async () =>
      root.render(
        <TargetProfileSettings
          repositoryIds={["repo"]}
          load={async () => [profile]}
          save={async () => profile}
          remove={async () => {}}
        />,
      ),
    );
    const select = container.querySelector("select")!;
    await act(async () => {
      select.value = "repo";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("http");
    for (const text of ["alice", "note", "GET", "/note", "403", "••••"])
      expect(container.textContent).toContain(text);
    expect(container.innerHTML).not.toContain("private-account-reference");
  } finally {
    await act(async () => root.unmount());
  }
});
it("does not select a repository or start targets by default", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let reads = 0;
  try {
    await act(async () =>
      root.render(
        <TargetProfileSettings
          repositoryIds={["repo"]}
          load={async () => {
            reads++;
            return [];
          }}
          save={async () => {
            throw new Error("unexpected save");
          }}
          remove={async () => {}}
        />,
      ),
    );
    expect(reads).toBe(0);
    expect(container.querySelector("select")?.value).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});

it("invalid profile errors do not reveal credential references", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let saves = 0;
  try {
    await act(async () =>
      root.render(
        <TargetProfileSettings
          repositoryIds={["repo"]}
          load={async () => []}
          save={async (profile) => {
            saves++;
            return profile;
          }}
          remove={async () => {}}
        />,
      ),
    );
    await act(async () => {
      const select = container.querySelector("select")!;
      select.value = "repo";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const form = container.querySelector("form")!;
    (form.elements.namedItem("accountRefs") as HTMLInputElement).value = "private reference canary";
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(saves).toBe(0);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "The target profile is invalid. Check its fields and access rules.",
    );
    expect(container.textContent).not.toContain("private reference canary");
  } finally {
    await act(async () => root.unmount());
  }
});
