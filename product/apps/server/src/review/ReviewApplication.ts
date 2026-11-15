import * as SecretPreparation from "./input/SecretPreparation.ts";
import * as SecretPreparationStore from "./input/SecretPreparationStore.ts";
import * as CredentialGuard from "./input/CredentialGuard.ts";
import * as ScannerProcess from "./input/ScannerProcess.ts";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as HostPreparationRegistry from "./input/HostPreparationRegistry.ts";
import * as C from "@t3tools/contracts";
import { Context, Effect, FileSystem, Layer, Option, Path } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import * as Engine from "./AutomatedReviewService.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import * as Capabilities from "./ReviewCapabilityService.ts";
import * as Credentials from "./CredentialStore.ts";
import * as Reader from "./ContainedSourceReader.ts";
import * as Policy from "./EvidencePolicy.ts";
import * as Reports from "./ReportRenderer.ts";
import * as Resolver from "./ReviewRunnerResolver.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Store from "./ReviewStore.ts";
import * as Source from "./SourceAccess.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Containers from "./worker/ContainerController.ts";
import * as Preparation from "./worker/DependencyPreparation.ts";
import * as Worker from "./worker/ManagedWorker.ts";
import * as DeepAttempts from "./security/deep/DeepSecurityAttemptStore.ts";
import * as TargetSettings from "./security/TargetProfileSettingsService.ts";
import * as DeepHandoff from "./security/deep/DeepSecurityHandoff.ts";
import * as DeepCapacity from "./security/deep/DeepSecurityCapacity.ts";
import * as DeepStartup from "./security/deep/DeepSecurityStartup.ts";
import * as SecurityInvestigation from "./security/SecurityInvestigation.ts";
import * as CoverageLedger from "./security/CoverageLedger.ts";
import * as CoverageReuse from "./security/CoverageReuse.ts";
import * as InvestigationInputSource from "./security/InvestigationInputSource.ts";
import * as Guidance from "./security/Guidance.ts";
import * as ReviewMcpHost from "./runners/ReviewMcpHost.ts";
import * as ProtectionInvestigator from "./specialist/ProtectionInvestigator.ts";
import * as RequirementChallenge from "./specialist/RequirementChallenge.ts";
import * as TestIntervention from "./specialist/TestIntervention.ts";
import * as MonitorService from "./automatic/MonitorService.ts";
import * as ReviewScheduler from "./automatic/ReviewScheduler.ts";
import * as InputWatcher from "./automatic/InputWatcher.ts";
import * as WorkSelector from "./automatic/WorkSelector.ts";

const unavailable = (code: string) =>
  new C.ReviewError({
    code,
    message:
      "The configured review prerequisite is unavailable. Check owner setup and recorded limits.",
    field: null,
    retry: "none",
  });

/** Host support probing is deferred until an explicit capture/source read needs it. */
export const sourceReaderLayer = Layer.effect(
  Reader.ContainedSourceReader,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const scope = yield* Effect.scope;
    const get = yield* Effect.cached(
      Layer.buildWithScope(Reader.nodeLayer, scope).pipe(
        Effect.provideService(Path.Path, path),
        Effect.map((context) => Context.get(context, Reader.ContainedSourceReader)),
      ),
    );
    return Reader.ContainedSourceReader.of({
      assertRoot: (root) => get.pipe(Effect.flatMap((reader) => reader.assertRoot(root))),
      read: (root, path) => get.pipe(Effect.flatMap((reader) => reader.read(root, path))),
    });
  }),
);

/** Keys stay in the existing credential service; acquisition and failures are lazy and masked. */
export const credentialAccessLayer = Layer.effect(
  Settings.CredentialAccess,
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const get = yield* Effect.cached(
      Layer.buildWithScope(
        Credentials.layer.pipe(Layer.provide(Credentials.nodeKeyringLayer)),
        scope,
      ).pipe(
        Effect.map((context) => Context.get(context, Credentials.CredentialStore)),
        Effect.mapError(() => unavailable("CREDENTIAL_UNAVAILABLE")),
      ),
    );
    return Settings.CredentialAccess.of({ get: () => get });
  }),
);

/** The actual factory is built only for a selected immutable runtime, under the application scope. */
export const executionFactoryLayer = Layer.effect(
  Resolver.ExecutionFactory,
  Effect.gen(function* () {
    const store = yield* Store.ReviewStore;
    const source = yield* Source.SourceAccess;
    const scope = yield* Effect.scope;
    const suppliedCommands = yield* Effect.serviceOption(Containers.DockerCommands);
    return Resolver.ExecutionFactory.of({
      build: (configuration, capacity) =>
        Effect.gen(function* () {
          const runtime = Object.freeze({ ...configuration.runtime });
          const preparation = Object.freeze({
            registry: configuration.preparation.registry,
            commands: Object.freeze(
              configuration.preparation.commands.map((command) => Object.freeze([...command])),
            ),
          });
          const runtimeLayer = Layer.succeed(Containers.ContainerRuntime, runtime);
          const capacityLayer = Layer.succeed(Containers.ExecutionCapacity, capacity);
          const commandsLayer = Option.isSome(suppliedCommands)
            ? Layer.succeed(Containers.DockerCommands, suppliedCommands.value)
            : Containers.nodeCommandsLayer.pipe(Layer.provide(runtimeLayer));
          const controllerLayer = Containers.layer.pipe(
            Layer.provide(commandsLayer),
            Layer.provide(runtimeLayer),
            Layer.provide(capacityLayer),
          );
          const preparationLayer = Preparation.layer.pipe(
            Layer.provide(controllerLayer),
            Layer.provide(
              Layer.succeed(Preparation.Settings, { get: () => Effect.succeed(preparation) }),
            ),
          );
          const workerLayer = Worker.layer.pipe(
            Layer.provide(controllerLayer),
            Layer.provide(preparationLayer),
            Layer.provide(capacityLayer),
            Layer.provide(Layer.succeed(Store.ReviewStore, store)),
            Layer.provide(Layer.succeed(Source.SourceAccess, source)),
          );
          const context = yield* Layer.buildWithScope(workerLayer, scope);
          return Context.get(context, Worker.ManagedWorker);
        }),
    });
  }),
);

// Recovery completes before this store can reach settings, dispatch or HTTP. It never runs periodically.
const recoveredStoreLayer = Layer.effect(
  Store.ReviewStore,
  Effect.gen(function* () {
    const store = yield* Store.ReviewStore.pipe(Effect.provide(Store.layer));
    yield* store.recoverInterrupted();
    return store;
  }),
);
const authorityLayer = Authority.layer.pipe(
  Layer.provide(recoveredStoreLayer),
  Layer.provide(Configuration.layer),
);
const capabilityStoreLayer = CapabilityStore.layer.pipe(
  Layer.provide(Configuration.layer),
  Layer.provide(recoveredStoreLayer),
);
const capabilityLayer = Capabilities.layer.pipe(
  Layer.provide(capabilityStoreLayer),
  Layer.provide(Configuration.layer),
  Layer.provide(authorityLayer),
);
const preparationConfigurationLayer = Layer.effect(
  PreparationConfiguration.PreparationConfiguration,
  Effect.gen(function* () {
    const supplied = yield* Effect.serviceOption(PreparationConfiguration.PreparationConfiguration);
    if (Option.isSome(supplied)) return supplied.value;
    return yield* PreparationConfiguration.PreparationConfiguration.pipe(
      Effect.provide(HostPreparationRegistry.layer),
    );
  }),
);
const settingsLayer = Settings.layer.pipe(
  Layer.provide(preparationConfigurationLayer),
  Layer.provide(capabilityLayer),
  Layer.provide(recoveredStoreLayer),
  Layer.provide(authorityLayer),
  Layer.provide(Configuration.layer),
);
const targetSettingsLayer = TargetSettings.layer.pipe(
  Layer.provide(authorityLayer),
  Layer.provide(Configuration.layer),
  Layer.provide(credentialAccessLayer),
);
const sourceLayer = Source.layer.pipe(Layer.provide(recoveredStoreLayer));

/** No default storage root exists. Resolve the owner's retained binding only at the capture boundary. */
const snapshotLayer = Layer.effect(
  Snapshots.SnapshotService,
  Effect.gen(function* () {
    const settings = yield* Settings.ReviewSettingsService;
    const reader = yield* Reader.ContainedSourceReader;
    const store = yield* Store.ReviewStore;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return Snapshots.SnapshotService.of({
      capture: (repositoryId, input, requirements, exclusions) =>
        Effect.gen(function* () {
          const registered = yield* settings.sources();
          const snapshots = yield* Snapshots.SnapshotService.pipe(
            Effect.provide(Snapshots.layer),
            Effect.provideService(Snapshots.RegisteredRepositories, registered),
            Effect.provideService(Reader.ContainedSourceReader, reader),
            Effect.provideService(Store.ReviewStore, store),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          );
          return yield* snapshots.capture(repositoryId, input, requirements, exclusions);
        }),
    });
  }),
).pipe(Layer.provide(settingsLayer), Layer.provide(recoveredStoreLayer));

const factoryLayer = executionFactoryLayer.pipe(
  Layer.provide(sourceLayer),
  Layer.provide(recoveredStoreLayer),
);
const secretPreparationStoreLayer = SecretPreparationStore.layer.pipe(
  Layer.provide(Configuration.layer),
  Layer.provide(recoveredStoreLayer),
);
const scannerIOLayer = Layer.effect(
  ScannerProcess.ScannerProcessIO,
  Effect.gen(function* () {
    const supplied = yield* Effect.serviceOption(ScannerProcess.ScannerProcessIO);
    if (Option.isSome(supplied)) return supplied.value;
    return yield* ScannerProcess.ScannerProcessIO.pipe(Effect.provide(ScannerProcess.nodeIOLayer));
  }),
);
const secretPreparationLayer = SecretPreparation.layer.pipe(
  Layer.provide(CredentialGuard.layer),
  Layer.provide(
    ScannerProcess.layer.pipe(Layer.provide(scannerIOLayer), Layer.provide(DeepCapacity.layer)),
  ),
  Layer.provide(secretPreparationStoreLayer),
  Layer.provide(Configuration.layer),
  Layer.provide(recoveredStoreLayer),
);
// Constructing the host captures transport only; it opens no listener until a qualified dispatch.
const reviewHostLayer = Layer.effect(
  ReviewMcpHost.ReviewMcpHost,
  Effect.gen(function* () {
    const supplied = yield* Effect.serviceOption(ReviewMcpHost.ReviewMcpTransport);
    return yield* ReviewMcpHost.ReviewMcpHost.pipe(
      Effect.provide(
        ReviewMcpHost.layer.pipe(
          Layer.provide(
            Option.isSome(supplied)
              ? Layer.succeed(ReviewMcpHost.ReviewMcpTransport, supplied.value)
              : ReviewMcpHost.nodeTransportLayer,
          ),
        ),
      ),
    );
  }),
);
const resolverLayer = Resolver.layer.pipe(
  Layer.provide(reviewHostLayer),
  Layer.provide(secretPreparationLayer),
  Layer.provide(preparationConfigurationLayer),
  Layer.provide(capabilityStoreLayer),
  Layer.provide(settingsLayer),
  Layer.provide(Configuration.layer),
  Layer.provide(recoveredStoreLayer),
  Layer.provide(factoryLayer),
  Layer.provide(DeepCapacity.layer),
);
const enginePortsLayer = Layer.mergeAll(
  Layer.effect(
    Engine.CapabilityBindings,
    Effect.map(Capabilities.ReviewCapabilityService, (capabilities) =>
      Engine.CapabilityBindings.of({ bind: capabilities.bindTask }),
    ),
  ).pipe(Layer.provide(capabilityLayer)),
  Resolver.profilesLayer.pipe(Layer.provide(Configuration.layer)),
  Resolver.runnerDispatchLayer.pipe(Layer.provide(resolverLayer)),
  Resolver.executionSelectionLayer.pipe(Layer.provide(resolverLayer)),
  Settings.registeredRequirementSourcesLayer.pipe(Layer.provide(settingsLayer)),
  snapshotLayer,
  sourceLayer,
);
// Production M4.1c binding: the planner reads engine-owned inputs, and reuse is a recorded
// cross-review decision rather than a model or repository claim.
const coverageLedgerLayer = CoverageLedger.layer;
const coverageReuseLayer = CoverageReuse.layer.pipe(
  Layer.provide(coverageLedgerLayer),
  Layer.provide(recoveredStoreLayer),
);
const investigationInputsLayer = InvestigationInputSource.layer.pipe(
  Layer.provide(coverageReuseLayer),
  Layer.provide(sourceLayer),
  Layer.provide(recoveredStoreLayer),
);
const securityInvestigationLayer = SecurityInvestigation.layer.pipe(
  Layer.provide(investigationInputsLayer),
  Layer.provide(Guidance.layer),
  Layer.provide(recoveredStoreLayer),
);
// The specialist's review context and managed-check adapter are supplied per candidate by the
// engine; this layer owns only the durable store and requirement/challenge reasoning.
const protectionInvestigationLayer = ProtectionInvestigator.layer.pipe(
  Layer.provide(RequirementChallenge.layer),
  Layer.provide(TestIntervention.layer),
  Layer.provide(Policy.requirementVerificationLayer),
  Layer.provide(recoveredStoreLayer),
);

const engineLayer = Engine.layer.pipe(
  Layer.provide(targetSettingsLayer),
  Layer.provide(securityInvestigationLayer),
  Layer.provide(coverageLedgerLayer),
  Layer.provide(coverageReuseLayer),
  Layer.provide(Configuration.layer),
  Layer.provide(secretPreparationStoreLayer),
  Layer.provide(enginePortsLayer),
  Layer.provide(Policy.layer.pipe(Layer.provide(Policy.requirementVerificationLayer))),
  Layer.provide(protectionInvestigationLayer),
  Layer.provide(
    Reports.layer.pipe(
      Layer.provide(Configuration.layer),
      Layer.provide(capabilityStoreLayer),
      Layer.provide(secretPreparationStoreLayer),
      // Adapted reports read recorded coverage; without it they state coverage as unreported.
      Layer.provide(coverageLedgerLayer),
      Layer.provideMerge(DeepAttempts.layer),
    ),
  ),
  Layer.provide(recoveredStoreLayer),
);
const monitorRootsLayer = Layer.effect(
  MonitorService.MonitorRoots,
  Effect.gen(function* () {
    const settings = yield* Settings.ReviewSettingsService;
    return MonitorService.MonitorRoots.of({
      get: (repositoryId) =>
        Effect.gen(function* () {
          const sources = yield* settings.sources();
          return (yield* sources.get(repositoryId))?.root ?? null;
        }),
    });
  }),
).pipe(Layer.provide(settingsLayer));
const monitorLayer = MonitorService.layer.pipe(
  Layer.provideMerge(
    ReviewScheduler.layer.pipe(Layer.provide(ReviewScheduler.automatedReviewDispatchLayer)),
  ),
  Layer.provide(monitorRootsLayer),
  Layer.provide(InputWatcher.layer),
  Layer.provide(WorkSelector.layer),
  Layer.provide(snapshotLayer),
);

/** One memoized graph owns engine/store/configuration/authority and aggregate execution capacity. */
export const layer = Layer.mergeAll(
  settingsLayer,
  targetSettingsLayer,
  capabilityLayer,
  capabilityStoreLayer,
  authorityLayer,
  Configuration.layer,
  recoveredStoreLayer,
  resolverLayer,
  DeepCapacity.layer,
  // Exposed for the read-only coverage route; the engine and reports share this memoized ledger.
  coverageLedgerLayer,
  monitorLayer,
  // Unqualified preview: no remote worker; unresolved ownership quarantines shared capacity.
  DeepStartup.layer,
  DeepHandoff.layer.pipe(Layer.provide(DeepAttempts.layer), Layer.provide(recoveredStoreLayer)),
).pipe(
  // The monitor dispatcher and the HTTP surface share this one engine instance.
  Layer.provideMerge(engineLayer),
  Layer.provide(sourceLayer),
);
