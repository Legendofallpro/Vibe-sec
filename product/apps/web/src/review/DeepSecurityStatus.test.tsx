// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { DeepSecuritySettingsOption, DeepSecurityStatus } from "./DeepSecurityStatus";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const decodeView = Schema.decodeSync(C.DeepSecurityJobView);
const decodeHandoff = Schema.decodeSync(C.DeepSecurityHandoff);
const decodeRequirement = Schema.decodeSync(C.DeepSecurityRequirement);
const decodeSettingsStatus = Schema.decodeSync(C.DeepSecuritySettingsStatus);
type JobAttempt = C.DeepSecurityJobView["attempts"][number];
const attempt = (
  attemptId: string,
  state: C.DeepSecurityAttemptState,
  capacityReleased = state === "completed",
): JobAttempt => ({
  attemptId: C.DeepSecurityAttemptId.make(attemptId),
  phase: "running",
  state,
  capacityReleased,
  startedAt: 1,
});
const view = (
  attempts: ReadonlyArray<JobAttempt>,
  availability: C.DeepSecurityAvailability = "ready",
  handoffs: ReadonlyArray<C.DeepSecurityHandoff> = [],
  unmetRequirements: ReadonlyArray<C.DeepSecurityRequirement> = [],
) => decodeView({ reviewId: "review-1", availability, attempts, handoffs, unmetRequirements });

const render = async (value: C.DeepSecurityJobView) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<DeepSecurityStatus view={value} />));
  return {
    container,
    dispose: () => act(async () => root.unmount()),
  };
};

const settingsStatus = (
  overrides: Partial<C.DeepSecuritySettingsStatus> = {},
): C.DeepSecuritySettingsStatus =>
  decodeSettingsStatus({
    enabled: false,
    baseUrl: null,
    credential: "none",
    ready: false,
    qualificationReason: "protocol-unqualified",
    appliesOn: "restart",
    unmetRequirements: [],
    ...overrides,
  });

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const renderOption = async (
  status: C.DeepSecuritySettingsStatus,
  save: (edit: C.DeepSecuritySettingsEdit) => Promise<C.DeepSecuritySettingsStatus>,
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<DeepSecuritySettingsOption status={status} save={save} />));
  return {
    container,
    dispose: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
};

const switchControl = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[role="switch"]')!;
const checkbox = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const optionInput = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLInputElement>(
    `form[aria-label="Save deep security settings"] [name="${name}"]`,
  )!;
const action = (container: HTMLElement, label: string) =>
  Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  )!;

it("shows every attempt state separately from the source review", async () => {
  const states: ReadonlyArray<C.DeepSecurityAttemptState> = [
    "waiting",
    "uncertain start",
    "running",
    "partial",
    "cancelled",
    "unresolved cleanup",
    "completed",
  ];
  const rendered = await render(view(states.map((state, index) => attempt(`a${index}`, state))));
  try {
    for (const state of states) expect(rendered.container.textContent).toContain(state);
    expect(rendered.container.textContent).toContain(
      "The source review state is shown separately from this optional deep security stage.",
    );
  } finally {
    await rendered.dispose();
  }
});

it("incomplete_selected_stage_keeps_review_partial", async () => {
  const partial = await render(view([attempt("a1", "unresolved cleanup")]));
  try {
    expect(partial.container.textContent).toContain(
      "A selected deep security stage is incomplete; the review remains partial",
    );
  } finally {
    await partial.dispose();
  }
  const complete = await render(view([attempt("a1", "completed")]));
  try {
    expect(complete.container.textContent).not.toContain("review remains partial");
  } finally {
    await complete.dispose();
  }
});

it("disabled is stated plainly and renders no controls", async () => {
  const rendered = await render(view([], "disabled"));
  try {
    expect(rendered.container.textContent).toContain("Deep security testing is off");
    expect(rendered.container.textContent).toContain("no controls are shown");
    expect(rendered.container.querySelector("button,input,select")).toBeNull();
  } finally {
    await rendered.dispose();
  }
});

it("lists the server-derived reasons and keeps ordinary review available", async () => {
  const requirements = [
    decodeRequirement({
      code: "image-unpinned",
      message: "The deep security service image is not pinned to a digest.",
    }),
    decodeRequirement({
      code: "cleanup-unproven",
      message: "Owned sandbox cleanup has not been proven.",
    }),
  ];
  const rendered = await render(view([], "unavailable", [], requirements));
  try {
    expect(rendered.container.textContent).toContain(
      "The deep security service image is not pinned to a digest.",
    );
    expect(rendered.container.textContent).toContain("Owned sandbox cleanup has not been proven.");
    expect(rendered.container.textContent).toContain("image-unpinned");
    expect(rendered.container.textContent).toContain(
      "Ordinary source review remains available without deep security testing.",
    );
  } finally {
    await rendered.dispose();
  }
});

it("keeps the settings option non-selectable and lists every server reason while it is off", async () => {
  const status = settingsStatus({
    enabled: false,
    baseUrl: "http://deep.test:8080",
    credential: "stored",
    ready: false,
    unmetRequirements: [
      {
        code: "model-route-missing",
        message: "No model route is configured for the deep security worker.",
      },
      {
        code: "runtime-unqualified",
        message: "The PentAGI runtime is not installed and qualified.",
      },
    ],
  });
  const save = vi.fn((_edit: C.DeepSecuritySettingsEdit) => Promise.resolve(status));
  const rendered = await renderOption(status, save);
  try {
    expect(rendered.container.textContent).toContain(
      "An optional security tester attacks a throwaway copy of your app and its findings are replayed before anything is called proven.",
    );
    expect(rendered.container.textContent).toContain(
      "No model route is configured for the deep security worker.",
    );
    expect(rendered.container.textContent).toContain(
      "The PentAGI runtime is not installed and qualified.",
    );
    expect(rendered.container.textContent).toContain("model-route-missing");
    expect(rendered.container.textContent).toContain("Token stored");
    expect(rendered.container.textContent).toContain("Applies after the next restart.");
    expect(checkbox(rendered.container).disabled).toBe(true);
    expect(action(rendered.container, "Remove stored token").disabled).toBe(false);
  } finally {
    await rendered.dispose();
  }
});

it("becomes selectable when the server reports ready and saves the exact edit without a token", async () => {
  const status = settingsStatus({
    enabled: false,
    baseUrl: "http://deep.test:8080",
    credential: "none",
    ready: true,
  });
  const pending = deferred<C.DeepSecuritySettingsStatus>();
  const save = vi.fn((_edit: C.DeepSecuritySettingsEdit) => pending.promise);
  const rendered = await renderOption(status, save);
  try {
    expect(checkbox(rendered.container).disabled).toBe(false);
    optionInput(rendered.container, "baseUrl").value = "http://deep.test:9090";
    await act(async () => switchControl(rendered.container).click());
    expect(checkbox(rendered.container).checked).toBe(true);
    const saved = settingsStatus({
      enabled: true,
      baseUrl: "http://deep.test:9090",
      credential: "none",
      ready: true,
    });
    await act(async () => {
      action(rendered.container, "Save deep security settings").click();
      pending.resolve(saved);
      await pending.promise;
    });
    expect(save).toHaveBeenCalledTimes(1);
    const edit = save.mock.calls[0]![0];
    expect(edit).toEqual({ enabled: true, baseUrl: "http://deep.test:9090" });
    expect("token" in edit).toBe(false);
    expect(rendered.container.textContent).toContain("Saved deep security settings.");
  } finally {
    await rendered.dispose();
  }
});

it("sends a typed token once and never renders it after the save", async () => {
  const status = settingsStatus({
    enabled: true,
    baseUrl: "http://deep.test:8080",
    credential: "none",
    ready: true,
  });
  const pending = deferred<C.DeepSecuritySettingsStatus>();
  const save = vi.fn((_edit: C.DeepSecuritySettingsEdit) => pending.promise);
  const rendered = await renderOption(status, save);
  try {
    const token = "deep-security-dom-canary";
    optionInput(rendered.container, "token").value = token;
    await act(async () => {
      action(rendered.container, "Save deep security settings").click();
      pending.resolve(
        settingsStatus({
          enabled: true,
          baseUrl: "http://deep.test:8080",
          credential: "stored",
          ready: true,
        }),
      );
      await pending.promise;
    });
    expect(save.mock.calls[0]![0]).toEqual({
      enabled: true,
      baseUrl: "http://deep.test:8080",
      token,
    });
    expect(optionInput(rendered.container, "token").value).toBe("");
    expect(rendered.container.textContent).not.toContain(token);
    expect(rendered.container.innerHTML).not.toContain(token);
    expect(rendered.container.textContent).toContain("Token stored");
  } finally {
    await rendered.dispose();
  }
});

it("removes a stored token with null while requirements stay unmet", async () => {
  const status = settingsStatus({
    enabled: false,
    baseUrl: null,
    credential: "stored",
    ready: false,
    unmetRequirements: [
      {
        code: "cleanup-unproven",
        message: "Owned sandbox cleanup has not been proven.",
      },
    ],
  });
  const pending = deferred<C.DeepSecuritySettingsStatus>();
  const save = vi.fn((_edit: C.DeepSecuritySettingsEdit) => pending.promise);
  const rendered = await renderOption(status, save);
  try {
    await act(async () => {
      action(rendered.container, "Remove stored token").click();
      pending.resolve(
        settingsStatus({
          enabled: false,
          baseUrl: null,
          credential: "none",
          ready: false,
          unmetRequirements: status.unmetRequirements ?? [],
        }),
      );
      await pending.promise;
    });
    expect(save.mock.calls[0]![0]).toEqual({
      enabled: false,
      baseUrl: null,
      token: null,
    });
    expect(rendered.container.textContent).toContain("No token");
    expect(rendered.container.textContent).not.toContain("Token stored");
  } finally {
    await rendered.dispose();
  }
});

it("shows a status message and keeps the form values when the save fails", async () => {
  const status = settingsStatus({
    enabled: true,
    baseUrl: "http://deep.test:8080",
    credential: "stored",
    ready: true,
  });
  const pending = deferred<C.DeepSecuritySettingsStatus>();
  const save = vi.fn((_edit: C.DeepSecuritySettingsEdit) => pending.promise);
  const rendered = await renderOption(status, save);
  try {
    const token = "unsaved-deep-security-token";
    optionInput(rendered.container, "baseUrl").value = "http://changed.test:9090";
    optionInput(rendered.container, "token").value = token;
    await act(async () => {
      action(rendered.container, "Save deep security settings").click();
      pending.reject(new Error("offline"));
      await pending.promise.catch(() => {});
    });
    expect(save.mock.calls[0]![0]).toEqual({
      enabled: true,
      baseUrl: "http://changed.test:9090",
      token,
    });
    expect(rendered.container.querySelector('[role="alert"]')?.textContent).toContain(
      "Deep security settings could not be saved.",
    );
    expect(optionInput(rendered.container, "baseUrl").value).toBe("http://changed.test:9090");
    expect(optionInput(rendered.container, "token").value).toBe(token);
    expect(checkbox(rendered.container).checked).toBe(true);
  } finally {
    await rendered.dispose();
  }
});

it("lets an owner switch off while requirements are unmet", async () => {
  const status = settingsStatus({
    enabled: true,
    baseUrl: "http://deep.test:8080",
    credential: "stored",
    ready: false,
    unmetRequirements: [
      {
        code: "network-confinement-unproven",
        message: "Network confinement has not been proven.",
      },
    ],
  });
  const pending = deferred<C.DeepSecuritySettingsStatus>();
  const save = vi.fn((_edit: C.DeepSecuritySettingsEdit) => pending.promise);
  const rendered = await renderOption(status, save);
  try {
    expect(checkbox(rendered.container).disabled).toBe(false);
    await act(async () => switchControl(rendered.container).click());
    expect(checkbox(rendered.container).checked).toBe(false);
    await act(async () => {
      action(rendered.container, "Save deep security settings").click();
      pending.resolve(
        settingsStatus({
          enabled: false,
          baseUrl: "http://deep.test:8080",
          credential: "stored",
          ready: false,
          unmetRequirements: status.unmetRequirements ?? [],
        }),
      );
      await pending.promise;
    });
    expect(save.mock.calls[0]![0]).toEqual({
      enabled: false,
      baseUrl: "http://deep.test:8080",
    });
    expect(rendered.container.textContent).toContain("Network confinement has not been proven.");
  } finally {
    await rendered.dispose();
  }
});

it("labels recorded leads as unverified and not findings", async () => {
  const handoff = decodeHandoff({
    version: 1,
    attemptId: "a1",
    outcome: "leads",
    activeState: "Inconclusive",
    leads: [
      {
        kind: "deep-security-lead",
        claim: "GET /notes/42 as bob returned alice's note",
        endpoint: "/notes/42",
        method: "GET",
        actor: "bob",
        excerptDigest: `sha256:${"a".repeat(64)}`,
        status: "unverified",
      },
    ],
    limitations: ["AGENT_AUTHORED", "REPLAY_REQUIRED"],
    observationIds: ["obs-1"],
    artifactId: "deep-security-leads-a1",
  });
  const rendered = await render(view([attempt("a1", "completed")], "ready", [handoff]));
  try {
    expect(rendered.container.textContent).toContain(
      "Unverified lead (agent-authored, not a finding)",
    );
    expect(rendered.container.textContent).toContain("GET /notes/42 as bob returned alice's note");
  } finally {
    await rendered.dispose();
  }
});
