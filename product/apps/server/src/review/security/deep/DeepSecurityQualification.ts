import type * as C from "@t3tools/contracts";

/** Short text for each stable requirement code. It never names an endpoint, path or credential. */
const requirementText = {
  "settings-unavailable": "Deep security settings could not be read.",
  "endpoint-missing": "No deep security service endpoint is configured.",
  "endpoint-invalid": "The saved deep security service endpoint is not a plain http or https URL.",
  "credential-missing": "No deep security service credential is stored.",
  "credential-unavailable": "The credential store cannot be read.",
  "model-route-missing": "No model route is configured for the deep security worker.",
  "image-unpinned": "The deep security service image is not pinned to a digest.",
  "image-invalid": "The deep security service image digest is invalid.",
  "runtime-unqualified": "The PentAGI runtime is not installed and qualified.",
  "network-confinement-unproven": "Network confinement for the worker has not been proven.",
  "cleanup-unproven": "Owned sandbox cleanup has not been proven.",
} satisfies Record<C.DeepSecurityRequirementCode, string>;

export const requirement = (code: C.DeepSecurityRequirementCode): C.DeepSecurityRequirement => ({
  code,
  message: requirementText[code],
});

/** Promotion requires a reviewed compatibility decision; saved settings cannot qualify a worker. */
const qualifications = [
  requirement("runtime-unqualified"),
  requirement("network-confinement-unproven"),
  requirement("cleanup-unproven"),
] as const satisfies ReadonlyArray<C.DeepSecurityRequirement>;

export type DeepSecurityRequirementState = {
  readonly endpoint: "missing" | "invalid" | "valid";
  readonly credential: "none" | "stored" | "unavailable";
  readonly modelRouteConfigured: boolean;
  readonly image: "pinned" | "unpinned" | "invalid";
};

/**
 * Combines the static qualification gates with the current settings and service identity state.
 * A client may show the list but cannot remove an entry from it.
 */
export const deepSecurityUnmetRequirements = (
  state: DeepSecurityRequirementState,
): ReadonlyArray<C.DeepSecurityRequirement> => {
  const specific: C.DeepSecurityRequirement[] = [];
  if (state.endpoint === "missing") specific.push(requirement("endpoint-missing"));
  if (state.endpoint === "invalid") specific.push(requirement("endpoint-invalid"));
  if (state.credential === "none") specific.push(requirement("credential-missing"));
  if (state.credential === "unavailable") specific.push(requirement("credential-unavailable"));
  if (!state.modelRouteConfigured) specific.push(requirement("model-route-missing"));
  if (state.image === "unpinned") specific.push(requirement("image-unpinned"));
  if (state.image === "invalid") specific.push(requirement("image-invalid"));
  return [...specific, ...qualifications];
};

export const qualification = {
  reason: "protocol-unqualified",
  unmetRequirements: [
    requirement("settings-unavailable"),
    ...qualifications,
  ] as ReadonlyArray<C.DeepSecurityRequirement>,
} as const;
