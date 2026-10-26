export const MIN_LENGTH = 3;
export const MAX_LENGTH = 20;

/** Validates a requested username and explains the first rule it breaks. */
export function validateUsername(name) {
  if (typeof name !== "string") {
    return { ok: false, reason: "not_a_string" };
  }
  if (!/^[a-z0-9_]+$/.test(name)) {
    return { ok: false, reason: "invalid_characters" };
  }
  if (name.length < MIN_LENGTH) {
    return { ok: false, reason: "too_short" };
  }
  if (name.length > MAX_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true };
}
