import * as migrationOperation0 from './sql-immediate/child-cleanup.mts';
import * as migrationOperation1 from './sql-immediate/child-submission-write.mts';
import * as migrationOperation2 from './sql-immediate/context-prepare.mts';
import * as migrationOperation3 from './sql-immediate/context-prepare/mutation.mts';
import * as migrationOperation4 from './sql-immediate/context-prepare/status.mts';
import * as migrationOperation5 from './sql-immediate/context-start-status.mts';
import * as migrationOperation6 from './sql-immediate/preview-cancel.mts';
import * as migrationOperation7 from './sql-immediate/preview-cancel/status.mts';
import * as migrationOperation8 from './sql-immediate/preview-prepare.mts';
import * as migrationOperation9 from './sql-immediate/preview-prepare/status.mts';
import * as migrationOperation10 from './sql-immediate/queued-compaction.mts';
import * as migrationOperation11 from './sql-immediate/steering-handoff.mts';
import * as migrationOperation12 from './sql-immediate/steering-handoff-finish.mts';
import * as migrationOperation13 from './sql-immediate/steering-handoff-cancel.mts';
import * as migrationOperation14 from './sql-immediate/steering-handoff-release.mts';
import * as migrationOperation15 from './sql-immediate/steering-handoff-status.mts';
import * as migrationOperation16 from './sql-immediate/task-settlement.mts';
import * as migrationOperation17 from './sql-immediate/writing-prepare.mts';
import * as deletion from './sql-immediate/deletion.mts';
import * as contextConfiguration from './sql-immediate/context-configuration.mts';
import {inspectQueueStart} from './sql-immediate/queued-start-status.mts';
import {inspectWritingStart} from './sql-immediate/writing-start-status.mts';
import {inspectSubmissionStart, type StartInspection} from './sql-immediate/kind-start-status.mts';
import {editInputQueue, inputQueueEditStatus} from './sql-immediate/queue-edit.mts';
import type {QueueEditIntent} from './sql-immediate/queue-edit/types.mts';
import * as createBound from './sql-immediate/create-bound.mts';
import * as fork from './sql-immediate/fork.mts';
import * as childSubmission from './sql-immediate/child-submission.mts';
import * as rename from './sql-immediate/rename.mts';
import * as archive from './sql-immediate/archive.mts';
import {checkCatalogEpoch} from './sql-immediate/epoch.mts';
import type {RenameConversation, ArchiveConversation} from '@research-assistant/agent-core/conversation';
import type {ValidatedArchive} from '../agent/repository/index.mts';
import {AuthorizeRollback, KIND, VERSION} from './sql-immediate/types.mts';
import {executeSql, sqlOperationStatus} from './sql-immediate/kernel.mts';
import * as receipts from './sql-immediate/receipts.mts';
import {Coordinator} from '@research-assistant/data-runtime';
import type {AdmissionGuard, CodecCounters, ReadFence, WriteOptions, WriteReceipt} from '@research-assistant/data-runtime';
import type {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import type {Account} from '@research-assistant/data-runtime';
import {AsyncMutex} from '../storage/synchronization.mts';
import type {Connection} from '../storage/connection.mts';
import {DataError} from './error.mts';
import * as bootstrap from './bootstrap.mts';
import {SqlProjector} from './journal.mts';
import type {JournalCommand} from './journal/command.mts';
import {register} from './operation-identity.mts';

type Tail<T extends readonly unknown[]> = T extends readonly [unknown, ...infer R] ? R : never;
export type SharedDatabase = Database;
export type IntoDatabase = Database;
/** Original production implementation is identity; raw connections use the explicit test factory. */
export function intoDatabase(value: IntoDatabase): Database {
  if (!(value instanceof Database)) throw new TypeError('paired application Database is required');
  return value;
}

/** SQL is released before admission, including rollback at the caller boundary. */
export class DatabaseGuard implements AsyncDisposable {
  private closed = false;
  constructor(readonly raw: Connection, private readonly admission: AdmissionGuard<JournalCommand, bigint> | undefined,
    private readonly release: () => void, private readonly finished: Promise<void>) {}
  fence(): ReadFence | undefined {return this.admission?.fence();}
  requireRecovery(): void {this.admission?.block();}
  async close(): Promise<void> {if (this.closed) return; this.closed = true; this.release(); await this.finished;}
  [Symbol.asyncDispose](): Promise<void> {return this.close();}
}

/** Owns the one paired coordinator, private SQL mutex and outer maintenance order. */
export class Database implements AsyncDisposable {
  private readonly maintenance = new AsyncMutex(undefined);
  private shared = false;
  private closeTask: Promise<void> | undefined;
  private constructor(readonly raw: AsyncMutex<Connection>, readonly owner: Coordinator<JournalCommand, bigint> | undefined) {}
  static async open(connection: Connection, filename: string, locked?: SqliteLog, counters?: CodecCounters, extentAccount?: Account): Promise<Database> {
    // This factory consumes SQL and any prelocked log, including setup failures.
    let log = locked;
    try {
      register(connection); await connection.exec('pragma synchronous=full;');
      const raw = new AsyncMutex(connection);
      log = await bootstrap.openPair(connection, filename, acquired => {log = acquired;}, locked, extentAccount === undefined ? {} : {extentAccount});
      let owner: Coordinator<JournalCommand, bigint>;
      try {owner = await Coordinator.openObserved(log, new SqlProjector(raw), {}, counters, 'caller');}
      catch (cause) {throw new DataError('Admission', String(cause), cause);}
      return new Database(raw, owner);
    } catch (cause) {
      const errors: unknown[] = [cause];
      let sqlClosed = !connection.open;
      if (!sqlClosed) {
        try {await connection.close(); sqlClosed = true;}
        catch (cleanup) {errors.push(cleanup);}
      }
      // Unknown SQL closure must retain the log's exclusive ownership.
      if (sqlClosed) {
        try {await log?.close();}
        catch (cleanup) {errors.push(cleanup);}
      }
      if (errors.length === 1) throw cause;
      throw new DataError('Admission', 'DATA_RUNTIME_OPEN_CLEANUP_FAILED: ' + errors.map(String).join('; '),
        new AggregateError(errors, 'database startup and cleanup failed'));
    }
  }
  /** Compatibility spelling retained by the original paired-backup tests. */
  static openWithLog(connection: Connection, filename: string, locked: SqliteLog): Promise<Database> {
    return Database.open(connection, filename, locked);
  }
  static forCompatibilityFixture(connection: Connection): Database {return new Database(new AsyncMutex(connection), undefined);}
  static lockExistingPair(connection: Connection, filename: string, extentAccount?: Account): Promise<SqliteLog | undefined> {return bootstrap.lockExistingPair(connection, filename, extentAccount);}
  share(): SharedDatabase {this.shared = true; return this;}
  static async prepareSchemaMigration(connection: Connection, filename: string, locked: SqliteLog, extentAccount?: Account): Promise<{connection: Connection; log: SqliteLog}> {
    const database = await Database.open(connection, filename, locked, undefined, extentAccount);
    if (database.shared) throw new DataError('Pair', 'startup database was shared before migration');
    if (!database.owner) throw new DataError('Unavailable');
    const {log} = await database.owner.shutdownIntoParts();
    if (database.shared) throw new DataError('Pair', 'startup SQL handle was shared before migration');
    return {connection, log: log as SqliteLog};
  }
  async lock(): Promise<DatabaseGuard> {
    if (this.closeTask !== undefined) throw new DataError('Unavailable');
    let resolveReady: ((guard: DatabaseGuard) => void) | undefined;
    let rejectReady: ((cause: unknown) => void) | undefined;
    let release: (() => void) | undefined;
    const held = new Promise<void>(resolve => {release = resolve;});
    const ready = new Promise<DatabaseGuard>((resolve, reject) => {resolveReady = resolve; rejectReady = reject;});
    let finished: Promise<void>;
    const use = async (admission?: AdmissionGuard<JournalCommand, bigint>): Promise<void> => {
      const sql = await this.raw.acquire();
      try {
        // The next turn ensures finished is assigned before the guard is published.
        await Promise.resolve();
        resolveReady?.(new DatabaseGuard(sql.value, admission, () => release?.(), finished));
        await held;
      } finally {sql.release();}
    };
    finished = this.owner ? this.owner.materializeGuard(use) : use();
    void finished.catch(cause => {rejectReady?.(new DataError('Admission', String(cause), cause));});
    return ready;
  }
  async withGuard<Value>(action: (guard: DatabaseGuard) => Promise<Value>): Promise<Value> {
    const guard = await this.lock(); try {return await action(guard);} finally {await guard.close();}
  }
  /** `targetConfirmed`: whether the provider of the binding's kind confirmed the target before the transaction; a kind a package provides is not Core's to look up. */
  authorizeRollback(command: AuthorizeRollback, targetConfirmed = false) {
    const fingerprint = command.fingerprint();
    return executeSql(this, command.operationId, (transaction, fence) => receipts.register(transaction, command, fence, fingerprint, targetConfirmed));
  }
  rollbackAuthorizationStatus(command: AuthorizeRollback) {
    return sqlOperationStatus(this, {operationId: command.operationId, kind: KIND, version: VERSION, fingerprint: command.fingerprint()});
  }
  renameConversation(command: RenameConversation) {return rename.renameConversation(this, command);}
  renameStatus(command: RenameConversation) {return rename.renameStatus(this, command);}
  archiveReplay(command: ArchiveConversation) {return archive.archiveReplay(this, command);}
  archiveConversation(command: ValidatedArchive) {return archive.archiveConversation(this, command);}
  archiveStatus(command: ArchiveConversation) {return archive.archiveStatus(this, command);}
  checkCatalogEpoch(operation: string, expected: string, phase: string) {return checkCatalogEpoch(this, operation, expected, phase);}
  createBoundConversation(command: Parameters<typeof createBound.createBoundConversation>[1], targetConfirmed = false) {return createBound.createBoundConversation(this, command, targetConfirmed);}
  boundConversationCreationStatus(command: Parameters<typeof createBound.boundConversationCreationStatus>[1]) {return createBound.boundConversationCreationStatus(this, command);}
  checkForkEpoch(operation: string, expected: string) {return fork.checkForkEpoch(this, operation, expected);}
  forkReplay(command: Parameters<typeof fork.forkReplay>[1]) {return fork.forkReplay(this, command);}
  forkConversation(prepared: Parameters<typeof fork.forkConversation>[1], targetConfirmed = false) {return fork.forkConversation(this, prepared, targetConfirmed);}
  forkStatus(command: Parameters<typeof fork.forkStatus>[1]) {return fork.forkStatus(this, command);}
  inspectChildSubmission(parent: string, child: string, request: string, binding: Parameters<typeof childSubmission.inspectChildSubmission>[4]) {return childSubmission.inspectChildSubmission(this, parent, child, request, binding);}
  editInputQueue(intent: QueueEditIntent) {return editInputQueue(this, intent);}
  inputQueueEditStatus(intent: QueueEditIntent) {return inputQueueEditStatus(this, intent);}
  inspectQueueStart(intent: Parameters<typeof inspectQueueStart>[1]) {return inspectQueueStart(this, intent);}
  inspectWritingStart(intent: Parameters<typeof inspectWritingStart>[1]) {return inspectWritingStart(this, intent);}
  inspectSubmissionStart(intent: Parameters<typeof inspectSubmissionStart>[1]): Promise<StartInspection> {return inspectSubmissionStart(this, intent);}
  completeDeletedWorkspaceGc(original: string, conversation: string, lease: string) {return deletion.completeDeletedWorkspaceGc(this, original, conversation, lease);}
  deleteConversationsBatch(prepared: Parameters<typeof deletion.deleteConversationsBatch>[1]) {return deletion.deleteConversationsBatch(this, prepared);}
  checkDeletionEpoch(operation: string, expected: string) {return deletion.checkDeletionEpoch(this, operation, expected);}
  static deletionCleanupNeeded(guard: DatabaseGuard, request: Parameters<typeof deletion.deletionCleanupNeeded>[1]) {return deletion.deletionCleanupNeeded(guard, request);}
  deletionReplay(request: Parameters<typeof deletion.deletionReplay>[1]) {return deletion.deletionReplay(this, request);}
  deleteConversation(prepared: Parameters<typeof deletion.deleteConversation>[1]) {return deletion.deleteConversation(this, prepared);}
  deletionStatus(request: Parameters<typeof deletion.deletionStatus>[1]) {return deletion.deletionStatus(this, request);}
  seedContextConfiguration(intent: contextConfiguration.ContextConfigurationSeedIntent,
    writing?: Parameters<typeof contextConfiguration.seedContextConfiguration>[2], reading?: Parameters<typeof contextConfiguration.seedContextConfiguration>[3],
    analysis?: Parameters<typeof contextConfiguration.seedContextConfiguration>[4]) {
    return contextConfiguration.seedContextConfiguration(this, intent, writing, reading, analysis);
  }
  contextConfigurationSeedStatus(intent: contextConfiguration.ContextConfigurationSeedIntent) {return contextConfiguration.contextConfigurationSeedStatus(this, intent);}
  contextConfigurationEnvironment(request: contextConfiguration.ContextConfigurationEnvironmentRequest) {return contextConfiguration.contextConfigurationEnvironment(this, request);}
  saveContextConfiguration(intent: contextConfiguration.ContextConfigurationIntent, writing?: Parameters<typeof contextConfiguration.saveContextConfiguration>[2], answers?: Parameters<typeof contextConfiguration.saveContextConfiguration>[3], inventories?: Parameters<typeof contextConfiguration.saveContextConfiguration>[4]) {
    return contextConfiguration.saveContextConfiguration(this, intent, writing, answers, inventories);
  }
  saveContextConfigurationWithScope(intent: contextConfiguration.ContextConfigurationIntent, writing?: Parameters<typeof contextConfiguration.saveContextConfigurationWithScope>[2], answers?: Parameters<typeof contextConfiguration.saveContextConfigurationWithScope>[3], inventories?: Parameters<typeof contextConfiguration.saveContextConfigurationWithScope>[4]) {
    return contextConfiguration.saveContextConfigurationWithScope(this, intent, writing, answers, inventories);
  }
  contextConfigurationStatus(intent: contextConfiguration.ContextConfigurationIntent) {return contextConfiguration.contextConfigurationStatus(this, intent);}
  prepareChildCleanup(...args: Tail<Parameters<typeof migrationOperation0.prepareChildCleanup>>) {return migrationOperation0.prepareChildCleanup(this, ...args);}
  prepareUnsubmittedChildCleanup(...args: Tail<Parameters<typeof migrationOperation0.prepareUnsubmittedChildCleanup>>) {return migrationOperation0.prepareUnsubmittedChildCleanup(this, ...args);}
  inspectChildCleanup(...args: Tail<Parameters<typeof migrationOperation0.inspectChildCleanup>>) {return migrationOperation0.inspectChildCleanup(this, ...args);}
  prepareChildSubmission(...args: Tail<Parameters<typeof migrationOperation1.prepareChildSubmission>>) {return migrationOperation1.prepareChildSubmission(this, ...args);}
  prepareContextOwned(...args: Tail<Parameters<typeof migrationOperation3.prepareContextOwned>>) {return migrationOperation3.prepareContextOwned(this, ...args);}
  prepareContextWithReader(...args: Tail<Parameters<typeof migrationOperation3.prepareContextWithReader>>) {return migrationOperation3.prepareContextWithReader(this, ...args);}
  contextPrepareStatus(...args: Tail<Parameters<typeof migrationOperation4.contextPrepareStatus>>) {return migrationOperation4.contextPrepareStatus(this, ...args);}
  replayContextPrepare(...args: Tail<Parameters<typeof migrationOperation4.replayContextPrepare>>) {return migrationOperation4.replayContextPrepare(this, ...args);}
  inspectContextStart(...args: Tail<Parameters<typeof migrationOperation5.inspectContextStart>>) {return migrationOperation5.inspectContextStart(this, ...args);}
  cancelQueuePreview(...args: Tail<Parameters<typeof migrationOperation6.cancelQueuePreview>>) {return migrationOperation6.cancelQueuePreview(this, ...args);}
  queuePreviewCancelStatus(...args: Tail<Parameters<typeof migrationOperation7.queuePreviewCancelStatus>>) {return migrationOperation7.queuePreviewCancelStatus(this, ...args);}
  replayQueuePreviewPrepare(...args: Tail<Parameters<typeof migrationOperation8.replayQueuePreviewPrepare>>) {return migrationOperation8.replayQueuePreviewPrepare(this, ...args);}
  prepareQueuePreview(...args: Tail<Parameters<typeof migrationOperation8.prepareQueuePreview>>) {return migrationOperation8.prepareQueuePreview(this, ...args);}
  prepareQueuePreviewContext(...args: Tail<Parameters<typeof migrationOperation8.prepareQueuePreviewContext>>) {return migrationOperation8.prepareQueuePreviewContext(this, ...args);}
  readQueuePreviewPrepareStatus(...args: Tail<Parameters<typeof migrationOperation9.readQueuePreviewPrepareStatus>>) {return migrationOperation9.readQueuePreviewPrepareStatus(this, ...args);}
  replayQueuedCompactionPrepare(...args: Tail<Parameters<typeof migrationOperation10.replayQueuedCompactionPrepare>>) {return migrationOperation10.replayQueuedCompactionPrepare(this, ...args);}
  prepareQueuedCompaction(...args: Tail<Parameters<typeof migrationOperation10.prepareQueuedCompaction>>) {return migrationOperation10.prepareQueuedCompaction(this, ...args);}
  prepareQueuedCompactionContext(...args: Tail<Parameters<typeof migrationOperation10.prepareQueuedCompactionContext>>) {return migrationOperation10.prepareQueuedCompactionContext(this, ...args);}
  settleQueuedCompaction(...args: Tail<Parameters<typeof migrationOperation10.settleQueuedCompaction>>) {return migrationOperation10.settleQueuedCompaction(this, ...args);}
  readQueuedCompaction(...args: Tail<Parameters<typeof migrationOperation10.readQueuedCompaction>>) {return migrationOperation10.readQueuedCompaction(this, ...args);}
  prepareSteeringHandoff(...args: Tail<Parameters<typeof migrationOperation11.prepareSteeringHandoff>>) {return migrationOperation11.prepareSteeringHandoff(this, ...args);}
  inspectSteeringHandoffs(...args: Tail<Parameters<typeof migrationOperation11.inspectSteeringHandoffs>>) {return migrationOperation11.inspectSteeringHandoffs(this, ...args);}
  finishSteeringHandoff(...args: Tail<Parameters<typeof migrationOperation12.finishSteeringHandoff>>) {return migrationOperation12.finishSteeringHandoff(this, ...args);}
  cancelUnregisteredSteeringHandoff(...args: Tail<Parameters<typeof migrationOperation13.cancelUnregisteredSteeringHandoff>>) {return migrationOperation13.cancelUnregisteredSteeringHandoff(this, ...args);}
  releaseSteeringHandoff(...args: Tail<Parameters<typeof migrationOperation14.releaseSteeringHandoff>>) {return migrationOperation14.releaseSteeringHandoff(this, ...args);}
  inspectSteeringHandoffResolution(...args: Tail<Parameters<typeof migrationOperation15.inspectSteeringHandoffResolution>>) {return migrationOperation15.inspectSteeringHandoffResolution(this, ...args);}
  recordTaskSettlement(...args: Tail<Parameters<typeof migrationOperation16.recordTaskSettlement>>) {return migrationOperation16.recordTaskSettlement(this, ...args);}
  inspectTaskRunSettlement(...args: Tail<Parameters<typeof migrationOperation16.inspectTaskRunSettlement>>) {return migrationOperation16.inspectTaskRunSettlement(this, ...args);}
  taskSettlementStatus(...args: Tail<Parameters<typeof migrationOperation16.taskSettlementStatus>>) {return migrationOperation16.taskSettlementStatus(this, ...args);}
  replayWritingPrepare(...args: Tail<Parameters<typeof migrationOperation17.replayWritingPrepare>>) {return migrationOperation17.replayWritingPrepare(this, ...args);}
  prepareWriting(...args: Tail<Parameters<typeof migrationOperation17.prepareWriting>>) {return migrationOperation17.prepareWriting(this, ...args);}
  prepareWritingContext(...args: Tail<Parameters<typeof migrationOperation17.prepareWritingContext>>) {return migrationOperation17.prepareWritingContext(this, ...args);}
  writingPrepareStatus(...args: Tail<Parameters<typeof migrationOperation17.writingPrepareStatus>>) {return migrationOperation17.writingPrepareStatus(this, ...args);}
  logged(): boolean {return this.owner !== undefined;}
  write(command: JournalCommand, options: WriteOptions): Promise<WriteReceipt<bigint>> {
    if (this.closeTask !== undefined || !this.owner) return Promise.reject(new DataError('Unavailable'));
    return this.owner.write(command, options).catch(cause => {throw new DataError('Admission', String(cause), cause);});
  }
  async materialize(): Promise<void> {const guard = await this.lock(); await guard.close();}
  shutdown(): Promise<void> {
    return this.maintenance.run(async () => {try {await this.owner?.shutdown();} catch (cause) {throw new DataError('Admission', String(cause), cause);}});
  }
  /** Final App-owned teardown, after task shutdown. Keep log exclusion until SQL is known closed. */
  close(): Promise<void> {
    if (this.closeTask !== undefined) return this.closeTask;
    this.closeTask = this.maintenance.run(async () => {
      const errors: DataError[] = [];
      try {await this.owner?.shutdown();} catch (cause) {errors.push(new DataError('Admission', String(cause), cause));}
      let sqlClosed = false;
      try {await this.raw.runForDrop(connection => connection.close()); sqlClosed = true;}
      catch (cause) {errors.push(new DataError('Sql', String(cause), cause));}
      // An unknown SQL close must not admit a second owner of the same pair.
      if (sqlClosed) try {await this.owner?.close(false);} catch (cause) {errors.push(new DataError('Log', String(cause), cause));}
      if (errors.length > 1) throw new DataError('Admission', 'DATA_RUNTIME_CLOSE_FAILED: ' + errors.map(error => error.message).join('; '), new AggregateError(errors, 'DATA_RUNTIME_CLOSE_FAILED'));
      const failure = errors[0]; if (failure !== undefined) throw failure;
    });
    return this.closeTask;
  }
  [Symbol.asyncDispose](): Promise<void> {return this.close();}
}
