import {EditorBarrier} from '../agent/text-tools/editor-barrier.mts';
import {DeliveryTools} from '../agent/writing-delivery-tool.mts';
import type {AppStoreApplication} from './application.mts';
import {validateDataEnvironment, developmentDataDirectoryOverride} from './environment.mts';
import type {WorkspaceIdentity, FileVersion} from '@research-assistant/agent-core/workspace';
import type {WritingWorkspaceRequest} from '../agent/writing-workspace.mts';
import {checkAbsent} from '../agent/writing-workspace/absence.mts';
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
import type {Binding as NativeWritingContext} from '../runtime-plugins/project-files/context.mts';
import type {DoclingPreparation} from '../docling/preparation.mts';
import {AiError} from '../ai/error.mts';
import type {WritingContextError} from '../agent/writing-context.mts';
import {sourceDirectory} from '../agent/writing-resources.mts';
import type {WritingContextRequest} from '../agent/writing-context.mts';
import {backupBeforePendingMigrationsLocked, backupBeforePluginMigrationsLocked} from './backup.mts';
import {migrateWithRecoverySources} from './migration-execution.mts';
import {prepare} from './startup.mts';
import {StorageError} from './error.mts';
import {PublicationProofCache, PublicationProofs} from './publication-proofs.mts';
import {AsyncMutex, AsyncRwLock} from './synchronization.mts';
import {AppStorePorts} from './ports.mts';
import type {AiTaskProviders, AppStorePaths, AppStoreSources, ContextSourceProviders, PluginToolSource, SessionKindProviders} from './ports.mts';
import type {Connection} from './connection.mts';
import type {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {registerProjectionFunctions} from '../notes/projection-functions.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PdfObjectStore} from '../content/pdf-objects.mts';
import {Account} from '@research-assistant/data-runtime';
import {runCpuTask, type CpuTask} from '@research-assistant/node-runtime/cpu-worker';
import {openDataEnvironment, type DataEnvironmentLease} from '../migration/data-environment.mts';
import {hasPendingPluginMigrations, migratePluginData, type PluginSchemaStatus} from '../plugin-data/migrations.mts';
import {registerDeleteListeners} from '../plugin-data/delete-notifications.mts';

type StorePorts = {-readonly [K in keyof Omit<AppStorePorts, 'events'>]: AppStorePorts[K]} & {events?: AppStorePorts['events']};
interface SharedStoreState {
  readonly connection: SharedDatabase;
  readonly contentIo: AsyncRwLock;
  readonly retained: Set<string>;
  readonly bibliographyIo: AsyncMutex<void>;
  readonly proofs: PublicationProofCache;
  readonly textPatchBoot: string;
  readonly systemDocumentApprovals: Approvals;
  dataEnvironment: DataEnvironmentLease | undefined;
  docling?: DoclingPreparation;
  /** Fixed at startup with the selected packages. */
  readonly pluginSchemas: ReadonlyMap<string, PluginSchemaStatus>;
  /** Immutable identity values from the same plugin list used for migration. */
  readonly pluginDataSelection: {readonly complete: boolean; readonly keys: ReadonlyMap<string, string | null>};
}

/** Original AppStore factory and shared owners; plugin source selection remains App-owned. */
export class AppStore {
  private nativeWritingContextBinding: NativeWritingContext | undefined;
  private constructor(private readonly paths: AppStorePaths, private readonly ports: StorePorts,
    private readonly shared: SharedStoreState) {}
  clone(): AppStore {
    const store = new AppStore(this.paths, {...this.ports}, this.shared);
    store.nativeWritingContextBinding = this.nativeWritingContextBinding; store.testContentDirectory = this.testContentDirectory; return store;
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
    const pluginDataSelection = {complete: ports.pluginDataSelectionComplete === true, keys};
    const projectionRuntime = ports.noteProjectionRuntime;
    if (projectionRuntime === undefined) throw new Error('note_catalog_projection_runtime_missing');
    const directories = [path.join(paths.dataDirectory, 'objects'), path.join(paths.dataDirectory, 'manuscripts'),
      path.join(paths.dataDirectory, 'semantic-indexes'), path.join(paths.dataDirectory, 'cache', 'writing'), paths.agentConfigurationDirectory];
    try {for (const directory of directories) await mkdir(directory, {recursive: true});}
    catch (cause) {throw new StorageError('CreateDirectory', '', cause);}
    const databasePath = path.join(paths.dataDirectory, 'research-assistant.sqlite3');
    const logPath = path.join(paths.dataDirectory, 'data-log.sqlite');
    const extentAccount = await Account.inventoryFiles([databasePath, databasePath + '-wal', databasePath + '-shm', logPath, logPath + '-wal', logPath + '-shm'], 256n * 1024n * 1024n, 16n * 1024n * 1024n);
    const exists = async (filename: string): Promise<boolean> => {
      try {await stat(filename); return true;} catch (cause) {
        if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return false;
        throw cause;
      }
    };
    const databaseExisted = await exists(databasePath);
    if (!databaseExisted && await exists(logPath)) throw new DataError('Pair', 'SQL database missing beside existing log');
    const connection: Connection = ports.sqlConnectionFactory === undefined
      ? await sqlite3.open(databasePath) : await ports.sqlConnectionFactory(databasePath, {extentAccount});
    let startupLog: SqliteLog | undefined, database: Database | undefined;
    try {
      connection.configure('integerMode', 'mixed');
      registerProjectionFunctions(connection, projectionRuntime);
      startupLog = await Database.lockExistingPair(connection, logPath, extentAccount);
      const coreBackup = databaseExisted ? await backupBeforePendingMigrationsLocked(connection, path.join(paths.dataDirectory, 'backups'), startupLog) : undefined;
      const prepared = await prepare(connection, logPath, startupLog, extentAccount);
      startupLog = prepared.log ?? startupLog;
      await migrateWithRecoverySources(prepared.connection, {
        ...(ports.paperAnalysisSource === undefined ? {} : {paperAnalysisSource: ports.paperAnalysisSource}),
        ...(ports.candidateRecoverySource === undefined ? {} : {candidateRecoverySource: ports.candidateRecoverySource}),
        ...(ports.nativeNoteTrace === undefined ? {} : {native: ports.nativeNoteTrace}),
      });
      // Plugin schemas follow Core's, under the same backup and before serving.
      if (databaseExisted && coreBackup === undefined && await hasPendingPluginMigrations(prepared.connection, plugins))
        await backupBeforePluginMigrationsLocked(prepared.connection, path.join(paths.dataDirectory, 'backups'), startupLog, 'plugins');
      const pluginSchemas = await migratePluginData(prepared.connection, plugins);
      registerDeleteListeners(prepared.connection, plugins, pluginSchemas);
      database = await Database.open(prepared.connection, logPath, prepared.log, undefined, extentAccount);
      return new AppStore(paths, ports, {connection: database, pluginSchemas, pluginDataSelection, contentIo: new AsyncRwLock(), retained: new Set(),
        bibliographyIo: new AsyncMutex(undefined), proofs: new PublicationProofCache(), textPatchBoot: randomUUID(), systemDocumentApprovals: new Approvals(), dataEnvironment});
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
    const {source: testWritingResourceSource, contextSource: testWritingContextSource, workspaceSource: testWritingWorkspaceSource} = await import('../../tests/original/writing-resources/test-sources.mts');
    const dataDirectory = path.dirname(contentDirectory); const selected: AppStoreSources = {...coreSources()};
    delete selected.nativeNoteTrace;
    const store = new AppStore({dataDirectory, agentConfigurationDirectory: path.join(dataDirectory, 'test-config')},
      {...selected, writingContextSource: testWritingContextSource(), writingResourceSource: testWritingResourceSource(), writingWorkspaceSource: testWritingWorkspaceSource(),
        textEditors: new EditorBarrier(), writingDeliveryTools: new DeliveryTools()},
      {connection, contentIo: new AsyncRwLock(), retained: new Set(), bibliographyIo: new AsyncMutex(undefined),
        pluginSchemas: new Map(), pluginDataSelection: {complete: false, keys: new Map()}, proofs: new PublicationProofCache(), textPatchBoot: randomUUID(), systemDocumentApprovals: new Approvals(), dataEnvironment: undefined});
    // The test may supply objects outside the conventional path, as before.
    store.testContentDirectory = contentDirectory;
    const {withScope} = await import('../../tests/contracts/package-kind-fixture.mts');
    // A kind a package provides is answered by the stand-in, as the test sources answer for theirs.
    return withScope(await attach(store));
  }
  private testContentDirectory: string | undefined;
  setTestWritingDeliveryTools(tools: DeliveryTools): void {this.ports.writingDeliveryTools = tools;}
  withTestPaperMetadataSource(source: NonNullable<AppStoreSources['paperMetadataSource']>): AppStore {const copy = this.clone(); copy.ports.paperMetadataSource = source; return copy;}
  withTestPaperPortraitSource(source: NonNullable<AppStoreSources['paperPortraitSource']>): AppStore {const copy = this.clone(); copy.ports.paperPortraitSource = source; return copy;}
  withTestPaperReadingSource(source: NonNullable<AppStoreSources['paperReadingSource']>): AppStore {const copy = this.clone(); copy.ports.paperReadingSource = source; return copy;}
  withTestGenerationPolicySource(source: NonNullable<AppStoreSources['generationPolicySource']>): AppStore {const copy = this.clone(); copy.ports.generationPolicySource = source; return copy;}
  withTestContextCatalogSource(source: NonNullable<AppStoreSources['contextCatalogSource']>): AppStore {const copy = this.clone(); copy.ports.contextCatalogSource = source; return copy;}
  withoutStaticWritingContextSources(): AppStore {
    const copy = this.clone(); copy.nativeWritingContextBinding = undefined;
    delete copy.ports.writingContextSource; delete copy.ports.writingResourceSource;
    copy.ports.contextCatalogSource = {...copy.ports.contextCatalogSource, searchManuscripts: null}; return copy;
  }
  withoutStaticWritingWorkspaceSource(): AppStore {const copy = this.clone(); copy.nativeWritingContextBinding = undefined; delete copy.ports.writingWorkspaceSource; return copy;}
  withoutStaticWritingCompileSources(): AppStore {
    const copy = this.clone(); copy.nativeWritingContextBinding = undefined;
    delete copy.ports.writingCompileFeedbackSource; delete copy.ports.writingWorkspaceCompileSource; return copy;
  }
  async connection(): Promise<DatabaseGuard> {
    try {return await this.shared.connection.lock();}
    catch (cause) {if (!(cause instanceof DataError)) throw cause; throw new StorageError('DataInterface', '', cause);}
  }
  sharedAgentConnection(): SharedDatabase {return this.shared.connection;}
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
  notifyStructuredResourceChanged(resourceId: string, paperId: string | null = null): void {
    this.emitNotification('research-assistant:structured-resource-changed', {resourceId, paperId: paperId ?? null});
  }
  notifyAgentActivityChanged(): void {this.emitNotification('research-assistant:agent-activity-changed', null);}
  notifyAgentSubtasksChanged(parent?: string): void {this.emitNotification('research-assistant:agent-subtasks-changed', parent ? {parentConversationId: parent} : {});}
  private emitNotification(name: string, payload: JsonValue): void {
    try {void Promise.resolve(this.ports.events?.emit(name, payload)).catch(() => undefined);}
    catch { /* Original let _ = emit: delivery failure does not undo committed data. */ }
  }
  bibliographyIo() {return this.shared.bibliographyIo.acquire();}
  contentRead() {return this.shared.contentIo.read();}
  contentWrite() {return this.shared.contentIo.write();}
  contentDirectory(): string {return this.testContentDirectory ?? path.join(this.paths.dataDirectory, 'objects');}
  pdfObjects(): PdfObjectStore {return PdfObjectStore.forDirectory(this.contentDirectory());}
  manuscriptDirectory(): string {return path.join(this.paths.dataDirectory, 'manuscripts');}
  manuscriptFiles(id: string): ScopedTextFiles {return new ScopedTextFiles(this.manuscriptDirectory(), id);}
  semanticIndexDirectory(): string {return path.join(this.paths.dataDirectory, 'semantic-indexes');}
  writingCacheDirectory(): string {return path.join(this.paths.dataDirectory, 'cache', 'writing');}
  agentConfigurationDirectory(): string {return this.paths.agentConfigurationDirectory;}
  agentWorkspaceDirectory(): string {return path.join(this.paths.dataDirectory, 'agent-workspaces');}
  dataDirectory(): string {return this.paths.dataDirectory;}
  pluginWorkspacesDirectory(): string {return path.join(this.paths.dataDirectory, 'plugin-workspaces');}
  textEditors() {return this.ports.textEditors;}
  writingDeliveryTools() {return this.ports.writingDeliveryTools;}
  textPatchBoot(): string {return this.shared.textPatchBoot;}
  systemDocumentApprovals(): Approvals {return this.shared.systemDocumentApprovals;}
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
  bibliographyPublicationIsCurrent(id: string, fingerprint: Uint8Array): boolean {return this.shared.proofs.contains(id, fingerprint);}
  invalidateBibliographyPublication(id: string): void {this.shared.proofs.invalidate(id);}
  recordBibliographyPublication(id: string, fingerprint: Uint8Array): void {this.shared.proofs.record(id, fingerprint);}
  publicationProofs(): PublicationProofs {return new PublicationProofs(this.shared.proofs);}
  withNativeWritingContext(binding: NativeWritingContext): AppStore {const store = this.clone(); store.nativeWritingContextBinding = binding; return store;}
  nativeWritingContext(): NativeWritingContext | null {return this.nativeWritingContextBinding ?? null;}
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
  withNativeNoteTrace(binding: AppStorePorts['nativeNoteTrace']): AppStore {const store = this.clone(); if (binding === undefined) delete store.ports.nativeNoteTrace; else store.ports.nativeNoteTrace = binding; return store;}
  withRetrievalTraceSource(source: AppStorePorts['retrievalTraceSource']): AppStore {const store = this.clone(); if (source === undefined) delete store.ports.retrievalTraceSource; else store.ports.retrievalTraceSource = source; return store;}
  nativeNoteTrace() {return this.ports.nativeNoteTrace ?? null;}
  semanticIndexSource() {return this.ports.semanticIndexSource ?? null;}
  retrievalPreviewSource() {return this.ports.retrievalPreviewSource ?? null;}
  retrievalTraceSource() {return this.ports.retrievalTraceSource ?? null;}
  paperPortraitSource() {return this.ports.paperPortraitSource ?? null;}
  contextCatalogSource() {return this.ports.contextCatalogSource;}
  generationPolicySource() {return this.ports.generationPolicySource ?? null;}
  paperGenerationSource() {return this.ports.paperGenerationSource ?? null;}
  paperAnalysisSource() {return this.ports.paperAnalysisSource ?? null;}
  paperReadingSource() {return this.ports.paperReadingSource ?? null;}
  writingCompileFeedbackSource() {return this.ports.writingCompileFeedbackSource ?? null;}
  paperMetadataSource() {return this.ports.paperMetadataSource ?? null;}
  writingResourceSource() {return this.ports.writingResourceSource ?? null;}
  writingWorkspaceCompileSource() {return this.ports.writingWorkspaceCompileSource ?? null;}
  writingSourceDirectory() {return this.nativeWritingContextBinding ? sourceDirectory : this.ports.writingResourceSource?.sourceDirectory ?? null;}
  requireGenerationPolicySource() {if (!this.ports.generationPolicySource) throw new AiError('CapabilityUnavailable', 'native.source.generation_policy_source'); return this.ports.generationPolicySource;}
  requirePaperGenerationSource() {if (!this.ports.paperGenerationSource) throw new AiError('CapabilityUnavailable', 'native.source.paper_generation_source'); return this.ports.paperGenerationSource;}
  requirePaperReadingSource() {if (!this.ports.paperReadingSource) throw new AiError('CapabilityUnavailable', 'native.source.paper_reading_source'); return this.ports.paperReadingSource;}
  requirePaperAnalysisSource() {if (!this.ports.paperAnalysisSource) throw new AiError('CapabilityUnavailable', 'native.source.paper_analysis_source'); return this.ports.paperAnalysisSource;}
  writingWorkspaceSource() {return this.ports.writingWorkspaceSource ?? null;}
  writingCheckpointSource() {return this.ports.writingWorkspaceSource?.readCheckpoint ?? null;}
  snapshotWritingWorkspaceIn(database: Connection, root: string, scope: WorkspaceIdentity, request: WritingWorkspaceRequest,
    authorize: (scope: WorkspaceIdentity, manuscript: string) => void) {
    authorize(scope, request.manuscriptId);
    const source = this.ports.writingWorkspaceSource;
    if (!source) throw 'unavailable' satisfies WritingContextError;
    return source.snapshot(database, root, scope, request);
  }
  checkAbsentWritingFile(root: string, manuscript: string, filename: string) {return checkAbsent(root, manuscript, filename);}
  checkUnregisteredWritingFileIn(database: Connection, manuscript: string, filename: string) {
    const source = this.ports.writingWorkspaceSource; if (!source) throw 'unavailable' satisfies WritingContextError;
    return source.checkUnregistered(database, manuscript, filename);
  }
  checkRegisteredWritingFileIn(database: Connection, manuscript: string, filename: string, before: FileVersion) {
    const source = this.ports.writingWorkspaceSource; if (!source) throw 'unavailable' satisfies WritingContextError;
    return source.checkRegistered(database, manuscript, filename, before);
  }
  registerCreatedWritingFileIn(database: Connection, manuscript: string, filename: string, version: FileVersion) {
    const source = this.ports.writingWorkspaceSource; if (!source) throw 'unavailable' satisfies WritingContextError;
    return source.registerCreated(database, manuscript, filename, version);
  }
  updateRegisteredWritingFileIn(database: Connection, manuscript: string, filename: string, before: FileVersion, after: FileVersion | null) {
    const source = this.ports.writingWorkspaceSource; if (!source) throw 'unavailable' satisfies WritingContextError;
    return source.updateRegistered(database, manuscript, filename, before, after);
  }
  materializeWritingContextIn(database: Connection, request: WritingContextRequest) {
    if (!this.ports.writingContextSource) throw 'unavailable' satisfies WritingContextError;
    return this.ports.writingContextSource.selected(database, this.manuscriptDirectory(), request);
  }
  materializeCurrentWritingFileIn(database: Connection, manuscript: string, filename: string) {
    if (!this.ports.writingContextSource) throw 'unavailable' satisfies WritingContextError;
    return this.ports.writingContextSource.currentFile(database, this.manuscriptDirectory(), manuscript, filename);
  }
}
