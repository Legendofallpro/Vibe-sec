// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { ReviewMonitorsSettings } from "../routes/settings.review-monitors";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const decodeRecord = Schema.decodeUnknownSync(C.MonitorRecord);
const config = Schema.decodeSync(C.MonitorConfig)({
  repositoryId: "registered-repo",
  baseRef: "main",
  profileId: "saved-profile",
  profileVersion: 1,
  requirements: [],
  exclusions: [],
});
const record = (state: C.MonitorState): C.MonitorRecord =>
  decodeRecord({
    ...config,
    id: C.MonitorId.make("monitor-wire"),
    state,
    lastSnapshotId: null,
  });

const waitForText = (container: HTMLElement, expected: string) =>
  new Promise<void>((resolve) => {
    if (container.textContent?.includes(expected)) {
      resolve();
      return;
    }
    const observer = new MutationObserver(() => {
      if (container.textContent?.includes(expected)) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(container, { subtree: true, childList: true, characterData: true });
  });

it("monitor_pause_and_resume_round_trip", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let monitors: ReadonlyArray<C.MonitorRecord> = [record("enabled")];
  try {
    await act(async () =>
      root.render(
        <ReviewMonitorsSettings
          repositories={["registered-repo"]}
          profiles={[{ id: "saved-profile", version: 1 }]}
          load={async () => monitors}
          create={async () => record("enabled")}
          pause={async () => {
            monitors = [record("paused")];
            return monitors[0]!;
          }}
          resume={async () => {
            monitors = [record("enabled")];
            return monitors[0]!;
          }}
          remove={async () => {}}
        />,
      ),
    );
    await waitForText(container, "Enabled");
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((item) => item.textContent === "Pause monitor monitor-wire")!
        .click();
    });
    await waitForText(container, "Paused");
    expect(container.textContent).toContain("Resume monitor monitor-wire");
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((item) => item.textContent === "Resume monitor monitor-wire")!
        .click();
    });
    await waitForText(container, "Enabled");
    expect(container.textContent).toContain("Pause monitor monitor-wire");
    expect(container.textContent).not.toContain("Resume monitor monitor-wire");
  } finally {
    await act(async () => root.unmount());
  }
});

it("monitor_create_and_remove_round_trip", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let monitors: ReadonlyArray<C.MonitorRecord> = [];
  const created: C.MonitorConfig[] = [];
  try {
    await act(async () =>
      root.render(
        <ReviewMonitorsSettings
          repositories={["registered-repo"]}
          profiles={[{ id: "saved-profile", version: 1 }]}
          load={async () => monitors}
          create={async (input) => {
            created.push(input);
            monitors = [record("enabled")];
            return monitors[0]!;
          }}
          pause={async () => record("paused")}
          resume={async () => record("enabled")}
          remove={async () => {
            monitors = [];
          }}
        />,
      ),
    );
    await waitForText(container, "No monitors are configured.");
    const form = container.querySelector<HTMLFormElement>('form[aria-label="Create monitor"]')!;
    const repository = form.elements.namedItem("repositoryId") as HTMLSelectElement;
    repository.value = "registered-repo";
    repository.dispatchEvent(new Event("change", { bubbles: true }));
    const profile = form.elements.namedItem("profileId") as HTMLSelectElement;
    profile.value = "saved-profile:1";
    profile.dispatchEvent(new Event("change", { bubbles: true }));
    (form.elements.namedItem("baseRef") as HTMLInputElement).value = "main";
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await waitForText(container, "monitor-wire");
    expect(created).toEqual([config]);
    expect(container.textContent).toContain("Remove monitor monitor-wire");
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((item) => item.textContent === "Remove monitor monitor-wire")!
        .click();
    });
    await waitForText(container, "No monitors are configured.");
    expect(container.textContent).not.toContain("monitor-wire");
  } finally {
    await act(async () => root.unmount());
  }
});
