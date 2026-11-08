import * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Authority from "../ReviewAuthority.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Targets from "./TargetService.ts";

/** Backend registrations only. No HTTP/settings operation can populate these maps. */
export class TargetPreparationActions extends Context.Service<
  TargetPreparationActions,
  {
    readonly commands: Readonly<Record<string, ReadonlyArray<string>>>;
    readonly accounts: Readonly<
      Record<
        string,
        {
          readonly repositoryId: string;
          readonly actorId: string;
          readonly credentialRef: C.ConnectionId;
        }
      >
    >;
  }
>()("t3/review/security/TargetProfileSettingsService/TargetPreparationActions") {}

export class TargetProfileSettingsService extends Context.Service<
  TargetProfileSettingsService,
  {
    readonly list: (
      repositoryId: string,
    ) => Effect.Effect<
      ReadonlyArray<C.TargetProfileRegistration>,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly save: (
      input: C.TargetProfileRegistration,
    ) => Effect.Effect<
      C.TargetProfileRegistration,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly remove: (
      repositoryId: string,
      profileId: string,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly validate: (
      repositoryId: string,
      profileId: string,
    ) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/security/TargetProfileSettingsService") {}

const decode = Schema.decodeUnknownEffect(C.TargetProfileRegistration, {
  onExcessProperty: "error",
});
const decodeBody = Schema.decodeUnknownEffect(Schema.fromJsonString(C.TargetProfileRegistration), {
  onExcessProperty: "error",
});
const encode = Schema.encodeSync(Schema.fromJsonString(C.TargetProfileRegistration));
const validId = Schema.is(C.TargetProfileId);
const validRepositoryId = Schema.is(C.ReviewConfigurationId);
const denied = Targets.targetError;
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const authority = yield* Authority.ReviewAuthority;
  const configuration = yield* Configuration.ReviewConfigurationStore;
  // Host composition may register reviewed actions; an unconfigured host registers none.
  const actions: TargetPreparationActions["Service"] = Option.getOrElse(
    yield* Effect.serviceOption(TargetPreparationActions),
    () => ({ commands: {}, accounts: {} }),
  );
  const credentials = yield* Settings.CredentialAccess;
  const repository = Effect.fnUntraced(function* (id: string) {
    if (!validRepositoryId(id)) return yield* denied();
    const saved = yield* configuration.getRepository(id);
    if (!saved || saved.retired) return yield* denied();
  });
  const command = (id: string) =>
    Effect.suspend(() => {
      const argv = Object.hasOwn(actions.commands, id) ? actions.commands[id] : undefined;
      return validId(id) &&
        argv &&
        argv[0] === "node" &&
        argv.length <= 32 &&
        argv.every((arg) => !/[\0\r\n]/.test(arg))
        ? Effect.succeed([...argv])
        : Effect.fail(denied());
    });
  const accountRegistration = (ref: string) => {
    const registered = Object.hasOwn(actions.accounts, ref) ? actions.accounts[ref] : undefined;
    // Keep test credentials separate from model/provider credentials, even on the same keyring.
    return validId(ref) && registered?.credentialRef.startsWith("target-test-")
      ? registered
      : undefined;
  };
  const check = Effect.fnUntraced(function* (registration: C.TargetProfileRegistration) {
    yield* repository(registration.repositoryId);
    yield* command(registration.profile.startCommandId);
    yield* command(registration.profile.resetCommandId);
    const actors = new Set<string>();
    for (const ref of registration.profile.accountRefs) {
      const account = accountRegistration(ref);
      if (
        !account ||
        account.repositoryId !== registration.repositoryId ||
        actors.has(account.actorId)
      )
        return yield* denied();
      actors.add(account.actorId);
    }
    if (registration.profile.rules.some((rule) => !actors.has(rule.actorId)))
      return yield* denied();
  });
  const get = Effect.fnUntraced(function* (id: string) {
    if (!validId(id)) return yield* denied();
    const rows = yield* sql<{
      repository_id: string | null;
      body: string;
    }>`SELECT repository_id, body FROM review_target_profiles WHERE id = ${id}`.pipe(
      Effect.mapError(denied),
    );
    if (!rows[0]) return yield* denied();
    const value = yield* decodeBody(rows[0].body).pipe(Effect.mapError(denied));
    if (value.profile.id !== id || value.repositoryId !== rows[0].repository_id)
      return yield* denied();
    yield* check(value);
    return value;
  });
  const validate = Effect.fn("TargetProfileSettings.validate")(function* (
    repositoryId: string,
    profileId: string,
  ) {
    const saved = yield* get(profileId);
    if (saved.repositoryId !== repositoryId) return yield* denied();
  });
  const list = Effect.fn("TargetProfileSettings.list")(function* (repositoryId: string) {
    yield* authority.owner();
    yield* repository(repositoryId);
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_target_profiles WHERE repository_id = ${repositoryId} ORDER BY id`.pipe(
      Effect.mapError(denied),
    );
    return yield* Effect.forEach(rows, (row) => decodeBody(row.body).pipe(Effect.mapError(denied)));
  });
  const save = Effect.fn("TargetProfileSettings.save")(function* (
    raw: C.TargetProfileRegistration,
  ) {
    yield* authority.owner();
    const value = yield* decode(raw).pipe(Effect.mapError(denied));
    yield* check(value);
    // Profile ids are globally unique because TargetRegistry.get takes a single id. Never move one
    // across repositories; old jobs must continue to name the same repository authority.
    const saved = yield* sql<{
      id: string;
    }>`INSERT INTO review_target_profiles (id, repository_id, body) VALUES (${value.profile.id}, ${value.repositoryId}, ${encode(value)}) ON CONFLICT(id) DO UPDATE SET body = excluded.body WHERE review_target_profiles.repository_id = excluded.repository_id RETURNING id`.pipe(
      Effect.mapError(denied),
    );
    if (!saved[0]) return yield* denied();
    return value;
  });
  const remove = Effect.fn("TargetProfileSettings.remove")(function* (
    repositoryId: string,
    profileId: string,
  ) {
    yield* authority.owner();
    if (!validRepositoryId(repositoryId) || !validId(profileId)) return yield* denied();
    // Withdrawal of a backend action must not prevent an owner from removing its stale profile.
    const removed = yield* sql<{
      id: string;
    }>`DELETE FROM review_target_profiles WHERE id = ${profileId} AND repository_id = ${repositoryId} RETURNING id`.pipe(
      Effect.mapError(denied),
    );
    if (!removed[0]) return yield* denied();
  });
  const registry = Targets.TargetRegistry.of({
    get,
    command,
    account: (ref) =>
      Effect.gen(function* () {
        const registered = accountRegistration(ref);
        if (!registered) return yield* denied();
        const store = yield* credentials.get();
        const secret = yield* store.resolve(registered.credentialRef).pipe(Effect.mapError(denied));
        if (!secret.trim() || /[\r\n\0]/.test(secret)) return yield* denied();
        return { actorId: registered.actorId, headers: { Authorization: `Bearer ${secret}` } };
      }),
  });
  return Context.make(TargetProfileSettingsService, { list, save, remove, validate }).pipe(
    Context.add(Targets.TargetRegistry, registry),
  );
});
export const layer = Layer.effectContext(make);
