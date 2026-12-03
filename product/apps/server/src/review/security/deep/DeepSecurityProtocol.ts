/*
 * Selected wire shapes for the pinned external security service revision cffed94.
 *
 * Derived from the retained Go sources, not from a live service:
 * - `backend/pkg/server/response/http.go`: success bodies are `{status:"success", data}`.
 * - `flows-model.go`: flow statuses are created/running/waiting/finished/failed.
 * - `flows-service.go`: create answers HTTP 201 with the created Flow; list answers
 *   `{flows, total}`; update answers the current Flow.
 * - `backend__pkg__server__services__tasks.go` and `backend__pkg__server__models__tasks.go`:
 *   tasks answer `{tasks, total}`.
 * - `backend__pkg__server__services__termlogs.go`: termlogs answer `{termlogs, total}`.
 *
 * Extra fields the pinned models carry are ignored rather than rejected, because the real
 * responses contain more than the selected fields below. Unknown values in a selected field
 * are rejected, so a new status or payload shape fails closed instead of being guessed at.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const FLOW_STATUSES = ["created", "running", "waiting", "finished", "failed"] as const;
const FlowStatus = Schema.Literals(FLOW_STATUSES);
export type FlowStatus = typeof FlowStatus.Type;

/** Only these end the flow. Every other value is still alive. */
export const TERMINAL_FLOW_STATUSES: ReadonlySet<FlowStatus> = new Set(["finished", "failed"]);

const TaskStatus = Schema.Literals(["created", "running", "waiting", "finished", "failed"]);

/** A page larger than this is treated as a malformed read, not parsed into memory. */
const MAX_CONTROL_PAGE_ITEMS = 1_000;
const MAX_ARTIFACT_PAGE_ITEMS = 10_000;
/**
 * The listings refuse a request without paging and cap `pageSize` at 1,000 (live v2.2.0), so
 * the first page of 1,000 rows is read. A longer flow is not read past that page yet.
 */
export const ARTIFACT_PAGE_SIZE = 1_000;
export const ARTIFACT_PAGE_QUERY = `?page=1&pageSize=${ARTIFACT_PAGE_SIZE}&type=page`;
/** One response can never carry more than the request's 4 MiB output budget. */
const MAX_ITEM_TEXT = 4 * 1024 * 1024;

const positiveInt = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const nonNegativeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);

const FlowRow = Schema.Struct({ id: positiveInt, status: FlowStatus });
export type FlowRow = typeof FlowRow.Type;

const TaskRow = Schema.Struct({
  id: positiveInt,
  status: TaskStatus,
  flow_id: nonNegativeInt,
  result: Schema.String.check(Schema.isMaxLength(MAX_ITEM_TEXT)),
});
export type TaskRow = typeof TaskRow.Type;

const TermlogRow = Schema.Struct({
  id: positiveInt,
  type: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  text: Schema.String.check(Schema.isMaxLength(MAX_ITEM_TEXT)),
  flow_id: nonNegativeInt,
});
export type TermlogRow = typeof TermlogRow.Type;

const FlowResponse = Schema.Struct({
  status: Schema.Literal("success"),
  data: FlowRow,
});

const FlowPage = Schema.Struct({
  status: Schema.Literal("success"),
  data: Schema.Struct({
    flows: Schema.Array(FlowRow).check(Schema.isMaxLength(MAX_CONTROL_PAGE_ITEMS)),
    total: nonNegativeInt,
  }),
});
export type FlowPage = typeof FlowPage.Type;

const TaskPage = Schema.Struct({
  status: Schema.Literal("success"),
  data: Schema.Struct({
    tasks: Schema.Array(TaskRow).check(Schema.isMaxLength(MAX_ARTIFACT_PAGE_ITEMS)),
    total: nonNegativeInt,
  }),
});
export type TaskPage = typeof TaskPage.Type;

const TermlogPage = Schema.Struct({
  status: Schema.Literal("success"),
  data: Schema.Struct({
    termlogs: Schema.Array(TermlogRow).check(Schema.isMaxLength(MAX_ARTIFACT_PAGE_ITEMS)),
    total: nonNegativeInt,
  }),
});
export type TermlogPage = typeof TermlogPage.Type;

/** The page envelope without decoding each row, so one bad row can be omitted and recorded. */
const RawTaskPage = Schema.Struct({
  status: Schema.Literal("success"),
  data: Schema.Struct({
    tasks: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(MAX_ARTIFACT_PAGE_ITEMS)),
    total: nonNegativeInt,
  }),
});
const RawTermlogPage = Schema.Struct({
  status: Schema.Literal("success"),
  data: Schema.Struct({
    termlogs: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(MAX_ARTIFACT_PAGE_ITEMS)),
    total: nonNegativeInt,
  }),
});

/** The upstream per-row text bound, so a row over it can be recorded as oversized. */
export const MAX_ARTIFACT_ROW_BYTES = MAX_ITEM_TEXT;

const decode = <A>(schema: Schema.Decoder<A>, text: string): Option.Option<A> =>
  Schema.decodeUnknownOption(Schema.fromJsonString(schema))(text);

/** `POST /api/v1/flows/` answers HTTP 201 with the new flow. */
export const decodeCreatedFlow = (text: string) => decode(FlowResponse, text);

/** `GET /api/v1/flows/{id}` and the update acknowledgement carry one flow. */
export const decodeFlow = (text: string) => decode(FlowResponse, text);

/**
 * `GET /api/v1/flows/` answers `{data:{flows,total}}`. It is decoded for completeness, but
 * it cannot establish ownership after a lost create: a flow has no input field, and a task
 * input is not a flow identity. The adapter never reconciles through this list.
 */
export const decodeFlowPage = (text: string) => decode(FlowPage, text);

/** `GET /api/v1/flows/{id}/tasks/` */
export const decodeTaskPage = (text: string) => decode(TaskPage, text);

/** `GET /api/v1/flows/{id}/termlogs/` */
export const decodeTermlogPage = (text: string) => decode(TermlogPage, text);

/** The task page with each row left as received, for per-row validation and omission. */
export const decodeTaskPageRaw = (text: string) =>
  Option.map(decode(RawTaskPage, text), (page) => page.data.tasks);

/** The termlog page with each row left as received. */
export const decodeTermlogPageRaw = (text: string) =>
  Option.map(decode(RawTermlogPage, text), (page) => page.data.termlogs);

const decodeTaskRowOption = Schema.decodeUnknownOption(TaskRow);
const decodeTermlogRowOption = Schema.decodeUnknownOption(TermlogRow);
export const decodeTaskRow = (value: unknown) => decodeTaskRowOption(value);
export const decodeTermlogRow = (value: unknown) => decodeTermlogRowOption(value);
