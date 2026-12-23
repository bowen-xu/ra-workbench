import {EditorBarrier} from '../agent/text-tools/editor-barrier.mts';
import {DeliveryTools} from '../agent/workspace-delivery-tool.mts';
import type {AppStoreApplication} from './application.mts';
import {validateDataEnvironment, developmentDataDirectoryOverride} from './environment.mts';
import type {WorkspaceIdentity, FileVersion} from '@research-assistant/agent-core/workspace';
import type {ExecutionWorkspaceRequest} from '../agent/execution-workspace-capture.mts';
import {checkAbsent} from '../agent/execution-workspace-capture/absence.mts';
import {randomUUID} from 'node:crypto';
import {setImmediate as yieldImmediate} from 'node:timers/promises';
import {mkdir, stat, statfs} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {Database} from '../data-interface/database.mts';
import type {DatabaseGuard, SharedDatabase} from '../data-interface/database.mts';
import {DataError} from '../data-interface/error.mts';
import {ScopedTextFiles} from '../scoped-text-files.mts';
import {Approvals} from '../system-documents/approvals.mts';
import {PluginToolApprovals} from '../agent/plugin-tool-approvals.mts';
import {EMPTY_DEFINITIONS, registerDefinitionsForRoot, type Definition as SystemDocumentDefinition} from '../system-documents/registry.mts';
import type {TextResourceProviders} from '../plugin-data/text-resources.mts';
import type {DoclingPreparation} from '../docling/preparation.mts';
import {AiError} from '../ai/error.mts';
import type {WorkspaceContextError} from '../agent/workspace-context.mts';
import type {WorkspaceContextRequest} from '../agent/workspace-context.mts';
import {backupBeforePendingMigrationsLocked, backupBeforePluginMigrationsLocked} from './backup.mts';
import {migrateWithRecoverySources} from './migration-execution.mts';
import {prepare} from './startup.mts';
import {StorageError} from './error.mts';
import {PublicationProofCache, PublicationProofs} from './publication-proofs.mts';
import {AsyncMutex, AsyncRwLock} from './synchronization.mts';
import {issueContentLease, type ContentAccessToken, type ContentLease} from './content-access.mts';
import {AppStorePorts} from './ports.mts';
import type {AiTaskProviders, AppStorePaths, AppStoreSources, ContextSourceProviders, PluginToolSource, SessionKindProviders} from './ports.mts';
import type {Connection} from './connection.mts';
import type {RaftLog} from '@research-assistant/data-runtime/raft';
import {logHasFiles} from '../data-interface/bootstrap.mts';
import {registerProjectionFunctions} from '../notes/projection-functions.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PdfObjectStore} from '../content/pdf-objects.mts';
import {runCpuTask, type CpuTask} from '@research-assistant/node-runtime/cpu-worker';
import {openDataEnvironment, type DataEnvironmentLease} from '../migration/data-environment.mts';
import {hasPendingPluginMigrations, migratePluginData, persistVerifiedPluginSchemas, tryReadVerifiedPluginSchemas, type PluginSchemaStatus} from '../plugin-data/migrations.mts';
import {MIGRATIONS} from './migrations.mts';
import {registerDeleteListeners} from '../plugin-data/delete-notifications.mts';
import {pluginExecutionWorkspaceSource} from '../plugin-data/execution-workspace.mts';

type StorePorts = {-readonly [K in keyof Omit<AppStorePorts, 'events'>]: AppStorePorts[K]} & {events?: AppStorePorts['events']};
interface SharedStoreState {
  readonly connection: SharedDatabase;
  readonly contentIo: AsyncRwLock;
  readonly retained: Set<string>;
  readonly publicationIo: AsyncMutex<void>;
  readonly proofs: PublicationProofCache;
  readonly textPatchBoot: string;
  readonly systemDocumentApprovals: Approvals;
  readonly pluginToolApprovals: PluginToolApprovals;
  dataEnvironment: DataEnvironmentLease | undefined;
  docling?: DoclingPreparation;
  /** Fixed at startup with the selected packages. */
  readonly pluginSchemas: ReadonlyMap<string, PluginSchemaStatus>;
  /** Immutable identity values from the same plugin list used for migration. */
  readonly pluginDataSelection: {readonly complete: boolean; readonly keys: ReadonlyMap<string, string | null>};
}

function workspaceRootName(plugins: NonNullable<AppStoreSources['pluginData']>): string {
  for (const plugin of plugins) {
    for (const kind of plugin.submissionKinds) {
      if (kind.workspaceBuild?.artifactsRoot !== undefined) return kind.workspaceBuild.artifactsRoot;
    }
    if (plugin.contextSources.some(source => source.directory !== undefined) && plugin.adopts.length > 0) {
      return plugin.adopts[0]!;
    }
  }
  return 'workspaces';
}

/** Original AppStore factory and shared owners; plugin source selection remains App-owned. */
export class AppStore {
  private constructor(private readonly paths: AppStorePaths, private readonly ports: StorePorts,
    private readonly shared: SharedStoreState) {
    if (ports.systemDocuments !== undefined) registerDefinitionsForRoot(paths.agentConfigurationDirectory, ports.systemDocuments);
  }
  clone(): AppStore {
    const store = new AppStore(this.paths, {...this.ports}, this.shared);
    store.testContentDirectory = this.testContentDirectory; return store;
  }
  static async open(app: AppStoreApplication, sources: AppStoreSources): Promise<AppStore> {
    validateDataEnvironment(app.identifier, app.isDebugBuild, app.usesDevelopmentData);
    let dataDirectory: string; let agentConfigurationDirectory: string; let environment: DataEnvironmentLease | undefined;
    try {
      dataDirectory = (app.usesDevelopmentData ? developmentDataDirectoryOverride() : undefined) ?? await app.appDataDirectory();
      agentConfigurationDirectory = await app.appConfigurationDirectory();
      // A published migration generation is the only production data owner after
      // the old Tauri writer retires. Development profiles intentionally keep
      // their isolated direct directory and never consume this marker.
      if (!app.usesDevelopmentData) {
        let published = true;
        try {await stat(path.join(dataDirectory, '.data-environment.json'));}
        catch (cause) {if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') published = false; else throw cause;}
        if (published) {environment = await openDataEnvironment(dataDirectory); dataDirectory = environment.directory;}
      }
    } catch (cause) {if (cause instanceof StorageError) throw cause; throw new StorageError('AppData', '', cause);}
    try {return await AppStore.openWithPaths({dataDirectory, agentConfigurationDirectory}, AppStorePorts.forApp(app, sources), environment);}
    catch (cause) {try {await environment?.close();} catch {} throw cause;}
  }
  static async openWithPaths(paths: AppStorePaths, ports: AppStorePorts, dataEnvironment?: DataEnvironmentLease): Promise<AppStore> {
    // Capture identity values together, before any asynchronous startup work.
    const plugins = (ports.pluginData ?? []).map(plugin => Object.freeze({...plugin}));
    const keys = new Map<string, string | null>();
    for (const plugin of plugins) keys.set(plugin.pluginId, keys.has(plugin.pluginId) ? null : plugin.packageKey);
    for (const id of ports.pluginDataSelectionConflicts ?? []) keys.set(id, null);
    const identitySelectionComplete = ports.pluginIdentitySelectionComplete ?? (ports.pluginDataSelectionComplete === true);
    const pluginDataSelection = {complete: identitySelectionComplete, keys};
    const projectionRuntime = ports.noteProjectionRuntime;
    if (projectionRuntime === undefined) throw new Error('note_catalog_projection_runtime_missing');
    const workspaceRoot = workspaceRootName(plugins);
    const directories = [path.join(paths.dataDirectory, 'objects'), path.join(paths.dataDirectory, workspaceRoot),
      path.join(paths.dataDirectory, 'semantic-indexes'), path.join(paths.dataDirectory, 'cache', 'writing'),
      path.join(paths.dataDirectory, 'cache', 'agent-tmp'), paths.agentConfigurationDirectory];
    try {for (const directory of directories) await mkdir(directory, {recursive: true});}
    catch (cause) {throw new StorageError('CreateDirectory', '', cause);}
    const databasePath = path.join(paths.dataDirectory, 'research-assistant.sqlite3');
    const logPath = path.join(paths.dataDirectory, 'data-log');
    const exists = async (filename: string): Promise<boolean> => {
      try {await stat(filename); return true;} catch (cause) {
        if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return false;
        throw cause;
      }
    };
    const databaseExisted = await exists(databasePath);
    if (!databaseExisted && await logHasFiles(logPath)) throw new DataError('Pair', 'SQL database missing beside existing log');
    const connection: Connection = ports.sqlConnectionFactory === undefined
      ? await sqlite3.open(databasePath) : await ports.sqlConnectionFactory(databasePath);
    let startupLog: RaftLog | undefined, database: Database | undefined;
    try {
      connection.configure('integerMode', 'mixed');
      registerProjectionFunctions(connection, projectionRuntime);
      startupLog = await Database.lockExistingPair(connection, logPath);
      const coreBackup = databaseExisted ? await backupBeforePendingMigrationsLocked(connection, path.join(paths.dataDirectory, 'backups'), startupLog) : undefined;
      const prepared = await prepare(connection, logPath, startupLog);
      startupLog = prepared.log ?? startupLog;
      await migrateWithRecoverySources(prepared.connection, {
        ...(ports.startupRecoveryHook === undefined ? {} : {startupRecoveryHook: ports.startupRecoveryHook}),
      });
      // Plugin schemas follow Core's, under the same backup and before serving.
      const coreSchemaVersion = MIGRATIONS.at(-1)?.version ?? 0;
      const cacheOptions = {coreSchemaVersion, selectionComplete: ports.pluginDataSelectionComplete === true && (ports.pluginDataSelectionConflicts?.length ?? 0) === 0};
      let pluginSchemas = await tryReadVerifiedPluginSchemas(prepared.connection, plugins, cacheOptions);
      if (pluginSchemas === undefined) {
        if (databaseExisted && coreBackup === undefined && await hasPendingPluginMigrations(prepared.connection, plugins))
          await backupBeforePluginMigrationsLocked(prepared.connection, path.join(paths.dataDirectory, 'backups'), startupLog, 'plugins');
        pluginSchemas = await migratePluginData(prepared.connection, plugins);
        await persistVerifiedPluginSchemas(prepared.connection, plugins, pluginSchemas, cacheOptions);
      }
      registerDeleteListeners(prepared.connection, plugins, pluginSchemas);
      const executionWorkspaceSource = ports.executionWorkspaceSource ?? pluginExecutionWorkspaceSource(plugins, pluginSchemas);
      const resolvedPorts: AppStorePorts = executionWorkspaceSource === undefined ? ports : {...ports, executionWorkspaceSource};
      database = await Database.open(prepared.connection, logPath, prepared.log);
      const emitApprovalChanged = (conversationId: string, rootConversationId: string): void => {
        try {
          void Promise.resolve(resolvedPorts.events?.emit('research-assistant:agent-plugin-tool-approval-changed', {
            conversationId,
            rootConversationId,
          })).catch(() => undefined);
        } catch { /* Notification delivery failure does not undo state. */ }
      };
      return new AppStore(paths, resolvedPorts, {connection: database, pluginSchemas, pluginDataSelection, contentIo: new AsyncRwLock(), retained: new Set(),
        publicationIo: new AsyncMutex(undefined), proofs: new PublicationProofCache(), textPatchBoot: randomUUID(), systemDocumentApprovals: new Approvals(emitApprovalChanged), pluginToolApprovals: new PluginToolApprovals(), dataEnvironment});
    } catch (cause) {
      const errors: unknown[] = [cause];
      if (database !== undefined) {
        try {await database.close();} catch (cleanup) {errors.push(cleanup);}
      } else {
        // A lower startup owner may already have closed SQL on rejection.
        let sqlClosed = !connection.open;
        if (!sqlClosed) try {await connection.close(); sqlClosed = true;} catch (cleanup) {errors.push(cleanup);}
        if (sqlClosed) try {await startupLog?.close();} catch (cleanup) {errors.push(cleanup);}
      }
      if (errors.length === 1) throw cause;
      throw new StorageError('Database', 'DATA_RUNTIME_STARTUP_CLEANUP_FAILED: ' + errors.map(String).join('; '),
        new AggregateError(errors, 'DATA_RUNTIME_STARTUP_CLEANUP_FAILED'));
    }
  }
  static async forTest(connection: Connection, contentDirectory: string): Promise<AppStore> {
    return AppStore.forTestDatabase(Database.forCompatibilityFixture(connection), contentDirectory);
  }
  static async forTestDatabase(connection: SharedDatabase, contentDirectory: string): Promise<AppStore> {
    const {attach} = await import('./runtime-test-sources.mts');
    const {sources: coreSources} = await import('../app/core-sources.mts');
    const {source: testWorkspaceResourceSource, contextSource: testWorkspaceContextSource, workspaceSource: testExecutionWorkspaceSource} = await import('../../tests/original/workspace-resources/test-sources.mts');
    const dataDirectory = path.dirname(contentDirectory); const selected: AppStoreSources = {...coreSources()};
    const store = new AppStore({dataDirectory, agentConfigurationDirectory: path.join(dataDirectory, 'test-config')},
      {...selected, workspaceContextSource: testWorkspaceContextSource(), workspaceResourceSource: testWorkspaceResourceSource(), executionWorkspaceSource: testExecutionWorkspaceSource(),
        textEditors: new EditorBarrier(), workspaceDeliveryTools: new DeliveryTools()},
      {connection, contentIo: new AsyncRwLock(), retained: new Set(), publicationIo: new AsyncMutex(undefined),
        pluginSchemas: new Map(), pluginDataSelection: {complete: false, keys: new Map()}, proofs: new PublicationProofCache(), textPatchBoot: randomUUID(), systemDocumentApprovals: new Approvals(), pluginToolApprovals: new PluginToolApprovals(), dataEnvironment: undefined});
    // The test may supply objects outside the conventional path, as before.
    store.testContentDirectory = contentDirectory;
    const {withScope} = await import('../../tests/contracts/package-kind-fixture.mts');
    // A kind a package provides is answered by the stand-in, as the test sources answer for theirs.
    return withScope(await attach(store));
  }
  private testContentDirectory: string | undefined;
  setTestWorkspaceDeliveryTools(tools: DeliveryTools): void {this.ports.workspaceDeliveryTools = tools;}
  withTestContextCatalogSource(source: NonNullable<AppStoreSources['contextCatalogSource']>): AppStore {const copy = this.clone(); copy.ports.contextCatalogSource = source; return copy;}
  withoutStaticWorkspaceContextSources(): AppStore {
    const copy = this.clone();
    delete copy.ports.workspaceContextSource; delete copy.ports.workspaceResourceSource;
    copy.ports.contextCatalogSource = {...copy.ports.contextCatalogSource, searchWorkspaceResources: null}; return copy;
  }
  withoutStaticExecutionWorkspaceSource(): AppStore {const copy = this.clone(); delete copy.ports.executionWorkspaceSource; return copy;}
  async connection(): Promise<DatabaseGuard> {
    try {return await this.shared.connection.lock();}
    catch (cause) {if (!(cause instanceof DataError)) throw cause; throw new StorageError('DataInterface', '', cause);}
  }
  sharedAgentConnection(): SharedDatabase {return this.shared.connection;}
  /** Ensures the background-warmed DuckDB-WASM collation runtime is ready before
   * executing SQL writes that may trigger `ra_note_sort_key_v1`. */
  ensureNoteProjectionReady(): Promise<void> {
    return this.ports.noteProjectionRuntime?.ensureReady?.() ?? Promise.resolve();
  }
  /** Whether each selected plugin's data may be used in this run. */
  pluginSchema(pluginId: string): PluginSchemaStatus | undefined {return this.shared.pluginSchemas.get(pluginId);}
  /** Only a uniquely selected package from a complete startup data discovery. */
  pluginDataPackageKey(pluginId: string): string | null {
    return this.shared.pluginDataSelection.complete ? this.shared.pluginDataSelection.keys.get(pluginId) ?? null : null;
  }
  /** Verified plugin data declarations attached for this run. */
  pluginDataDeclarations(): NonNullable<AppStoreSources['pluginData']> {
    return this.ports.pluginData ?? [];
  }
  /** Release the published-environment lease after the paired SQL/log owner closes. */
  async releaseDataEnvironment(): Promise<void> {
    const environment = this.shared.dataEnvironment;
    if (environment === undefined) return;
    this.shared.dataEnvironment = undefined;
    await environment.close();
  }
  async query<Value>(query: (database: Connection) => Promise<Value>): Promise<Value> {
    return this.blocking(async store => store.shared.connection.withGuard(async guard => query(guard.raw)));
  }
  async blocking<Value>(operation: (store: AppStore) => Promise<Value>): Promise<Value> {
    // Native SQLite calls run in WorkerConnection's physical worker and filesystem
    // operations use Node's async APIs. Yield once before entering the owned
    // operation so a caller never observes a synchronous lock/IO turn.
    await yieldImmediate();
    return operation(this.clone());
  }
  /**
   * Run an explicitly serializable CPU producer on the shared Node worker
   * boundary. Arbitrary closures stay on their owning service; they are never
   * mislabeled as physical worker tasks.
   */
  async blockingCpu<Input, Value>(task: CpuTask<Input, Value>, signal?: AbortSignal): Promise<Value> {
    await yieldImmediate();
    return runCpuTask(task, signal);
  }
  notifyStructuredResourceChanged(resourceId: string, ownerId: string | null = null): void {
    this.emitNotification('research-assistant:structured-resource-changed', {resourceId, ownerId: ownerId ?? null});
  }
  notifyAgentActivityChanged(): void {this.emitNotification('research-assistant:agent-activity-changed', null);}
  notifyPluginDataChanged(pluginId: string, operation: string, resourceKind?: string, resourceId?: string): void {
    this.emitNotification('research-assistant:plugin-data-changed', {
      pluginId,
      operation,
      ...(resourceKind ? {resourceKind} : {}),
      ...(resourceId ? {resourceId} : {}),
    });
  }
  notifyAgentPluginToolsApprovalChanged(conversationId: string, rootConversationId?: string): void {
    this.emitNotification('research-assistant:agent-plugin-tool-approval-changed', {
      conversationId,
      rootConversationId: rootConversationId ?? conversationId,
    });
  }
  notifyAgentSubtasksChanged(parent?: string): void {this.emitNotification('research-assistant:agent-subtasks-changed', parent ? {parentConversationId: parent} : {});}
  private emitNotification(name: string, payload: JsonValue): void {
    try {void Promise.resolve(this.ports.events?.emit(name, payload)).catch(() => undefined);}
    catch { /* Original let _ = emit: delivery failure does not undo committed data. */ }
  }
  publicationIo() {return this.shared.publicationIo.acquire();}
  /** Level 1 shared content lock; its token proves the lock to transactional code. */
  async contentRead(signal?: AbortSignal): Promise<ContentLease> {return issueContentLease(await this.shared.contentIo.read(signal), 'read');}
  /** Level 1 exclusive content lock (GC and quarantine recovery). Prefer `withContentWrite`. */
  async contentWrite(signal?: AbortSignal): Promise<ContentLease> {return issueContentLease(await this.shared.contentIo.write(signal), 'write');}
  /** Level 1 exclusive content lock inside a lexical re-entry guard. */
  withContentWrite<Result>(action: (token: ContentAccessToken) => Promise<Result>, signal?: AbortSignal): Promise<Result> {
    return this.shared.contentIo.withWrite(async () => {
      const lease = issueContentLease({value: undefined, release: () => undefined, [Symbol.dispose]: () => undefined}, 'write');
      try {return await action(lease.value);}
      finally {lease.release();}
    }, signal);
  }
  contentDirectory(): string {return this.testContentDirectory ?? path.join(this.paths.dataDirectory, 'objects');}
  pdfObjects(): PdfObjectStore {return PdfObjectStore.forDirectory(this.contentDirectory());}
  workspaceResourceDirectory(): string {return path.join(this.paths.dataDirectory, workspaceRootName(this.ports.pluginData ?? []));}
  workspaceScopedFiles(id: string): ScopedTextFiles {return new ScopedTextFiles(this.workspaceResourceDirectory(), id);}
  semanticIndexDirectory(): string {return path.join(this.paths.dataDirectory, 'semantic-indexes');}
  workspaceCacheDirectory(): string {return path.join(this.paths.dataDirectory, 'cache', 'writing');}
  agentTmpDirectory(): string {return path.join(this.paths.dataDirectory, 'cache', 'agent-tmp');}
  agentConfigurationDirectory(): string {return this.paths.agentConfigurationDirectory;}
  agentWorkspaceDirectory(): string {return path.join(this.paths.dataDirectory, 'agent-workspaces');}
  dataDirectory(): string {return this.paths.dataDirectory;}
  pluginWorkspacesDirectory(): string {return path.join(this.paths.dataDirectory, 'plugin-workspaces');}
  textEditors() {return this.ports.textEditors;}
  workspaceDeliveryTools() {return this.ports.workspaceDeliveryTools;}
  textPatchBoot(): string {return this.shared.textPatchBoot;}
  systemDocumentApprovals(): Approvals {return this.shared.systemDocumentApprovals;}
  pluginToolApprovals(): PluginToolApprovals {return this.shared.pluginToolApprovals;}
  doclingPreparation(): DoclingPreparation | undefined {return this.shared.docling;}
  installDoclingPreparation(preparation: DoclingPreparation): boolean {
    if (this.shared.docling !== undefined) return false;
    this.shared.docling = preparation; return true;
  }
  async contentDiskSpace(): Promise<readonly [bigint, bigint]> {
    try {const stats = await statfs(this.contentDirectory(), {bigint: true}); return [stats.bavail * stats.bsize, stats.blocks * stats.bsize];}
    catch (cause) {throw new StorageError('DiskSpace', '', cause);}
  }
  async ensureContentImportCapacity(incomingBytes: bigint): Promise<void> {
    const [available] = await this.contentDiskSpace();
    if (available < incomingBytes || available - incomingBytes < 512n * 1024n * 1024n) throw new StorageError('InsufficientDiskSpace');
  }
  retainContentForSession(hash: string): void {this.shared.retained.add(hash);}
  isContentSessionRetained(hash: string): boolean {return this.shared.retained.has(hash);}
  publicationProofIsCurrent(id: string, fingerprint: Uint8Array): boolean {return this.shared.proofs.contains(id, fingerprint);}
  invalidatePublicationProof(id: string): void {this.shared.proofs.invalidate(id);}
  recordPublicationProof(id: string, fingerprint: Uint8Array): void {this.shared.proofs.record(id, fingerprint);}
  publicationProofs(): PublicationProofs {return new PublicationProofs(this.shared.proofs);}
  contextSourceProviders(): ContextSourceProviders | null {return this.ports.contextSourceProviders ?? null;}
  withContextSourceProviders(providers: ContextSourceProviders | undefined): AppStore {const store = this.clone(); if (providers === undefined) delete store.ports.contextSourceProviders; else store.ports.contextSourceProviders = providers; return store;}
  sessionKinds(): SessionKindProviders | null {return this.ports.sessionKinds ?? null;}
  modelTransforms() {return this.ports.modelTransforms ?? null;}
  sessionKindInventory() {return this.ports.sessionKindInventory ?? null;}
  withSessionKindInventory(inventory: import('./ports.mts').SessionKindInventory): AppStore {
    const store = this.clone(); store.ports.sessionKindInventory = Object.freeze({complete:inventory.complete,conflicts:Object.freeze([...inventory.conflicts])}); return store;
  }
  withSessionKinds(providers: SessionKindProviders | undefined): AppStore {const store = this.clone(); if (providers === undefined) delete store.ports.sessionKinds; else store.ports.sessionKinds = providers; return store;}
  aiTasks(): AiTaskProviders | null {return this.ports.aiTasks ?? null;}
  withAiTasks(providers: AiTaskProviders | undefined): AppStore {const store = this.clone(); if (providers === undefined) delete store.ports.aiTasks; else store.ports.aiTasks = providers; return store;}
  agentToolSource(): PluginToolSource | null {return this.ports.agentToolSource ?? null;}
  withAgentToolSource(source: PluginToolSource | undefined): AppStore {const store = this.clone(); if (source === undefined) delete store.ports.agentToolSource; else store.ports.agentToolSource = source; return store;}
  systemDocuments(): readonly SystemDocumentDefinition[] {return this.ports.systemDocuments ?? EMPTY_DEFINITIONS;}
  withSystemDocuments(definitions: readonly SystemDocumentDefinition[] | undefined): AppStore {
    const store = this.clone();
    if (definitions === undefined) delete store.ports.systemDocuments;
    else store.ports.systemDocuments = definitions;
    registerDefinitionsForRoot(this.paths.agentConfigurationDirectory, definitions ?? EMPTY_DEFINITIONS);
    return store;
  }
  textResources(): TextResourceProviders | null {return this.ports.textResources ?? null;}
  withTextResources(providers: TextResourceProviders | undefined): AppStore {const store = this.clone(); if (providers === undefined) delete store.ports.textResources; else store.ports.textResources = providers; return store;}
  withRetrievalTraceSource(source: AppStorePorts['retrievalTraceSource']): AppStore {const store = this.clone(); if (source === undefined) delete store.ports.retrievalTraceSource; else store.ports.retrievalTraceSource = source; return store;}
  retrievalTraceSource() {return this.ports.retrievalTraceSource ?? null;}
  contextCatalogSource() {return this.ports.contextCatalogSource;}
  workspaceResourceSource() {return this.ports.workspaceResourceSource ?? null;}
  workspaceSourceDirectory() {return this.ports.workspaceResourceSource?.sourceDirectory ?? null;}
  executionWorkspaceSource() {return this.ports.executionWorkspaceSource ?? null;}
  workspaceCheckpointSource() {return this.ports.executionWorkspaceSource?.readCheckpoint ?? null;}
  snapshotExecutionWorkspaceIn(database: Connection, root: string, scope: WorkspaceIdentity, request: ExecutionWorkspaceRequest,
    authorize: (scope: WorkspaceIdentity, workspaceResource: string) => void) {
    authorize(scope, request.resourceId);
    const source = this.ports.executionWorkspaceSource;
    if (!source) throw 'unavailable' satisfies WorkspaceContextError;
    return source.snapshot(database, root, scope, request);
  }
  checkAbsentWorkspaceFile(root: string, workspaceResource: string, filename: string) {return checkAbsent(root, workspaceResource, filename);}
  checkUnregisteredWorkspaceFileIn(database: Connection, workspaceResource: string, filename: string) {
    const source = this.ports.executionWorkspaceSource; if (!source) throw 'unavailable' satisfies WorkspaceContextError;
    return source.checkUnregistered(database, workspaceResource, filename);
  }
  checkRegisteredWorkspaceFileIn(database: Connection, workspaceResource: string, filename: string, before: FileVersion) {
    const source = this.ports.executionWorkspaceSource; if (!source) throw 'unavailable' satisfies WorkspaceContextError;
    return source.checkRegistered(database, workspaceResource, filename, before);
  }
  registerCreatedWorkspaceFileIn(database: Connection, workspaceResource: string, filename: string, version: FileVersion) {
    const source = this.ports.executionWorkspaceSource; if (!source) throw 'unavailable' satisfies WorkspaceContextError;
    return source.registerCreated(database, workspaceResource, filename, version);
  }
  updateRegisteredWorkspaceFileIn(database: Connection, workspaceResource: string, filename: string, before: FileVersion, after: FileVersion | null) {
    const source = this.ports.executionWorkspaceSource; if (!source) throw 'unavailable' satisfies WorkspaceContextError;
    return source.updateRegistered(database, workspaceResource, filename, before, after);
  }
  materializeWorkspaceContextIn(database: Connection, request: WorkspaceContextRequest) {
    if (!this.ports.workspaceContextSource) throw 'unavailable' satisfies WorkspaceContextError;
    return this.ports.workspaceContextSource.selected(database, this.workspaceResourceDirectory(), request);
  }
  materializeCurrentWorkspaceFileIn(database: Connection, workspaceResource: string, filename: string) {
    if (!this.ports.workspaceContextSource) throw 'unavailable' satisfies WorkspaceContextError;
    return this.ports.workspaceContextSource.currentFile(database, this.workspaceResourceDirectory(), workspaceResource, filename);
  }
}
