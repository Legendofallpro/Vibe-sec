import { Schema } from "effect";

/**
 * A plain model review of the same change a Vibe-sec review covers, recorded for comparison.
 * It is unverified model text: nothing in it was executed or checked.
 */
export const PlainBaseline = Schema.Struct({
  reviewId: Schema.String,
  state: Schema.Literals(["running", "finished", "failed"]),
  model: Schema.String,
  baseRef: Schema.String,
  headRef: Schema.String,
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(Schema.Number),
  exitCode: Schema.NullOr(Schema.Number),
  timedOut: Schema.Boolean,
  truncated: Schema.Boolean,
  output: Schema.NullOr(Schema.String),
  failure: Schema.NullOr(Schema.String),
});
export type PlainBaseline = typeof PlainBaseline.Type;
