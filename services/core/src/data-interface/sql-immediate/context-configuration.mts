import {createHash} from 'node:crypto';
import {encodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import {ContextSessionError} from '../../agent/context-session/error.mts';
import * as configuration from '../../agent/context-session/configuration.mts';
import type {Configuration} from '../../agent/context-session/configuration.mts';
import type {LabelAnswers} from '../../agent/context-session/label-questions.mts';
import type {InventoryAnswers} from '../../agent/context-session/inventory-questions.mts';
import type {OwnershipAnswers} from '../../agent/context-session/ownership-questions.mts';
import {seedExistingStructuredContext} from '../../ai/index.mts';
import {WritingScope, type WritingResourceSource} from '../../agent/writing-resources.mts';
import {AiError} from '../../ai/error.mts';
import {MutexPoisonedError} from '../../storage/synchronization.mts';
import type {PaperReadingSource} from '../../ai/paper-reading-source.mts';
import type {PaperAnalysisSource} from '../../ai/analysis-source.mts';
import type {Connection} from '../../storage/connection.mts';
import type {Database} from '../database.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt, SqlImmediateStatus} from './types.mts';
import {admissionError, executeSql, sqlOperationStatus, unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';

const FAMILY = 'agent.context.configuration.save';
const SEED_FAMILY = 'agent.context.configuration.seed';
const NIL = '00000000-0000-0000-0000-000000000000';
export class ContextConfigurationSeedIntent {
  constructor(readonly operationId: string, readonly conversationId: string, readonly expectedEpoch: string) {}
  clone(): ContextConfigurationSeedIntent {return new ContextConfigurationSeedIntent(this.operationId, this.conversationId, this.expectedEpoch);}
  identity(): ReceiptIdentity {
    const invalid = () => new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.operationId, undefined, 'context-configuration-seed-validate', 'invalid_seed_intent'));
    if ([this.operationId, this.conversationId, this.expectedEpoch].includes(NIL)) throw invalid();
    let bytes: Uint8Array;
    try {bytes = encodeJsonValue([SEED_FAMILY, 1n, {operationId: this.operationId, conversationId: this.conversationId, expectedEpoch: this.expectedEpoch}]);}
    catch {throw invalid();}
    return {operationId: this.operationId, kind: SEED_FAMILY, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
  }
}
export class ContextConfigurationIntent {
  constructor(readonly operationId: string, readonly conversationId: string, readonly expectedEpoch: string,
    readonly expectedRevision: bigint, readonly state: JsonValue) {}
  clone(): ContextConfigurationIntent {return new ContextConfigurationIntent(this.operationId, this.conversationId, this.expectedEpoch, this.expectedRevision, structuredClone(this.state));}
  identity(): ReceiptIdentity {
    const invalid = () => new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.operationId, undefined, 'context-configuration-validate', 'invalid_configuration_intent'));
    if ([this.operationId, this.conversationId, this.expectedEpoch].includes(NIL) || this.expectedRevision < 0n
      || this.expectedRevision >= 9007199254740991n || encodeCanonicalJsonValue(this.state).byteLength > 1048576) throw invalid();
    let bytes: Uint8Array;
    try {
      // Original tuple contains an ordered intent struct followed by a generic
      // serde_json::Value. Only that final Value uses BTreeMap key ordering.
      const header = encodeJsonValue([FAMILY, 1n, {operationId: this.operationId, conversationId: this.conversationId,
        expectedEpoch: this.expectedEpoch, expectedRevision: this.expectedRevision}]);
      bytes = Buffer.concat([header.subarray(0, -2), Buffer.from(',"state":'), encodeCanonicalJsonValue(this.state), Buffer.from('}]')]);
    } catch {throw invalid();}
    return {operationId: this.operationId, kind: FAMILY, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
  }
}
export interface ContextConfigurationEnvironmentRequest {readonly operationId: string; readonly conversationId: string;}
export class ContextConfigurationFailure extends Error {
  constructor(readonly kind: 'Domain' | 'Storage', readonly original: ContextSessionError | SqlImmediateFailure) {super(String(original), {cause: original}); this.name = 'ContextConfigurationFailure';}
  toJSON() {return this.original instanceof ContextSessionError ? this.original.toWire() : this.original.toJSON();}
}
interface DomainSignal {error?: ContextSessionError;}
function business(error: unknown, operation: string, fence: ReadFence, signal: DomainSignal, phase: string): SqlImmediateFailure {
  if (!(error instanceof ContextSessionError)) throw error;
  if (error.kind === 'Unavailable') return new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, phase, 'configuration_validation_unavailable'));
  signal.error = error; return new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
}
async function restoreDomain(result: Promise<SqlImmediateReceipt>, signal: DomainSignal): Promise<SqlImmediateReceipt> {
  try {return await result;} catch (cause) {
    if (cause instanceof SqlImmediateFailure && cause.kind === 'Domain' && signal.error) throw new ContextConfigurationFailure('Domain', signal.error);
    if (cause instanceof SqlImmediateFailure) throw new ContextConfigurationFailure('Storage', cause); throw cause;
  }
}
export function seedContextConfiguration(database: Database, intent: ContextConfigurationSeedIntent,
  writing: WritingResourceSource | null = null, reading: PaperReadingSource | null = null, analysis: PaperAnalysisSource | null = null): Promise<SqlImmediateReceipt> {
  intent = intent.clone();
  return seedContextConfigurationWith(database, intent, transaction => seedExistingStructuredContext(analysis, reading, transaction, intent.conversationId, writing));
}
export async function seedContextConfigurationWith(database: Database, intent: ContextConfigurationSeedIntent,
  seed: (transaction: Connection) => Promise<void>): Promise<SqlImmediateReceipt> {
  intent = intent.clone();
  let identity: ReceiptIdentity;
  try {identity = intent.identity();} catch (cause) {if (!(cause instanceof SqlImmediateFailure)) throw cause; throw new ContextConfigurationFailure('Storage', cause);}
  const signal: DomainSignal = {};
  return restoreDomain(executeSql(database, intent.operationId, async (transaction, fence) => {
    if (intent.expectedEpoch !== fence.epoch) throw new SqlImmediateFailure('Conflict', diagnostic(intent.operationId, fence, 'context-configuration-seed', 'data_epoch_changed'));
    await receipts.checkState(transaction, intent.operationId, fence, 'context-configuration-seed');
    await receipts.checkCrossKind(transaction, intent.operationId, fence, 'context-configuration-seed');
    try {await configuration.check(transaction, intent.conversationId, true);} catch (cause) {throw business(cause, intent.operationId, fence, signal, 'context-configuration-seed-validate');}
    const saved = await receipts.lookup(transaction, identity, fence, 'context-configuration-seed'); if (saved) return saved;
    try {await seed(transaction);} catch (cause) {
      if (!(cause instanceof AiError)) throw cause;
      if (cause.kind === 'Database') {if (cause.databaseError === undefined) throw cause; throw receipts.storage(intent.operationId, fence, 'context-configuration-seed', cause.databaseError);}
      throw new SqlImmediateFailure('Unavailable', diagnostic(intent.operationId, fence, 'context-configuration-seed', cause.code()));
    }
    return receipts.insert(transaction, identity, fence);
  }), signal);
}
function assertStatusEpoch(status: SqlImmediateStatus, expected: string, operation: string, phase: string): SqlImmediateStatus {
  const epoch = status.kind === 'committed' ? status.receipt.epoch : status.epoch;
  if (epoch !== expected) throw new SqlImmediateFailure('Conflict', SqlImmediateDiagnostic.forOperation(operation, undefined, phase, 'data_epoch_changed'));
  return status;
}
export async function contextConfigurationSeedStatus(database: Database, intent: ContextConfigurationSeedIntent): Promise<SqlImmediateStatus> {
  return assertStatusEpoch(await sqlOperationStatus(database, intent.identity()), intent.expectedEpoch, intent.operationId, 'context-configuration-seed-status');
}
export async function contextConfigurationStatus(database: Database, intent: ContextConfigurationIntent): Promise<SqlImmediateStatus> {
  return assertStatusEpoch(await sqlOperationStatus(database, intent.identity()), intent.expectedEpoch, intent.operationId, 'context-configuration-status');
}

export async function contextConfigurationEnvironment(database: Database, request: ContextConfigurationEnvironmentRequest): Promise<readonly [ReadFence, Configuration | null]> {
  request = {operationId: request.operationId, conversationId: request.conversationId};
  const operation = request.operationId;
  if (operation === NIL || request.conversationId === NIL) throw new ContextConfigurationFailure('Storage', new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(operation, undefined, 'context-configuration-environment', 'invalid_configuration_scope')));
  const owner = database.owner; if (!owner) throw new ContextConfigurationFailure('Storage', unmanaged(operation));
  let entered = false;
  try {return await owner.materializeGuard(async admission => {
    entered = true; const fence = admission.fence();
    const sql = await database.raw.acquire().catch(cause => {
      if (!(cause instanceof MutexPoisonedError)) throw cause;
      admission.block(); throw new ContextConfigurationFailure('Storage', new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'context-configuration-environment', 'sql_mutex_poisoned')));
    }); const connection = sql.value;
    try {
      if (connection.inTransaction) {admission.block(); throw new ContextConfigurationFailure('Storage', new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'context-configuration-environment', 'sql_transaction_open')));}
      try {await connection.exec('begin deferred');} catch (cause) {
        if (connection.inTransaction) {admission.block(); throw new ContextConfigurationFailure('Storage', new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'context-configuration-environment', 'read_transaction_begin_unconfirmed').sqlite(cause)));}
        throw new ContextConfigurationFailure('Storage', receipts.storage(operation, fence, 'context-configuration-environment', cause));
      }
      let saved: Configuration | null = null; let failure: {error: unknown} | null = null;
      try {
        await receipts.checkState(connection, operation, fence, 'context-configuration-environment');
        saved = await configuration.readIn(connection, request.conversationId);
      } catch (cause) {
        failure = {error: cause instanceof SqlImmediateFailure ? new ContextConfigurationFailure('Storage', cause)
          : cause instanceof ContextSessionError ? cause.kind === 'Unavailable'
            ? new ContextConfigurationFailure('Storage', new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, 'context-configuration-environment', 'configuration_read_unavailable')))
            : new ContextConfigurationFailure('Domain', cause)
          : cause};
      }
      let rollback: {error: unknown} | null = null; try {await connection.exec('rollback');} catch (cause) {rollback = {error: cause};}
      if (rollback !== null || connection.inTransaction) {admission.block(); throw new ContextConfigurationFailure('Storage', new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'context-configuration-environment', 'read_transaction_cleanup_failed').sqlite(rollback?.error)));}
      if (failure !== null) {
        const error = failure.error;
        if (error instanceof ContextConfigurationFailure && error.kind === 'Storage' && error.original.kind === 'Corrupt') admission.block();
        throw error;
      }
      return [fence, saved] as const;
    } finally {sql.release();}
  });} catch (cause) {
    if (entered) throw cause; throw new ContextConfigurationFailure('Storage', admissionError(operation, cause));
  }
}
export function saveContextConfiguration(database: Database, intent: ContextConfigurationIntent, writing: WritingResourceSource | null = null, answers?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers): Promise<SqlImmediateReceipt> {
  return saveContextConfigurationWithScope(database, intent, writing ? WritingScope.Static(writing) : null, answers, inventories, ownership);
}
export async function saveContextConfigurationWithScope(database: Database, intent: ContextConfigurationIntent, writing: WritingScope | null = null, answers?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers): Promise<SqlImmediateReceipt> {
  intent = intent.clone();
  let identity: ReceiptIdentity;
  try {identity = intent.identity();} catch (cause) {if (!(cause instanceof SqlImmediateFailure)) throw cause; throw new ContextConfigurationFailure('Storage', cause);}
  const signal: DomainSignal = {};
  return restoreDomain(executeSql(database, intent.operationId, async (transaction, fence) => {
    const operation = intent.operationId;
    if (intent.expectedEpoch !== fence.epoch) throw new SqlImmediateFailure('Conflict', diagnostic(operation, fence, 'context-configuration-save', 'data_epoch_changed'));
    await receipts.checkState(transaction, operation, fence, 'context-configuration-save'); await receipts.checkCrossKind(transaction, operation, fence, 'context-configuration-save');
    try {await configuration.check(transaction, intent.conversationId, true); await configuration.validateWithScope(transaction, intent.state, writing ?? null, answers, inventories, ownership);}
    catch (cause) {throw business(cause, operation, fence, signal, 'context-configuration-validate');}
    const saved = await receipts.lookup(transaction, identity, fence, 'context-configuration-save'); if (saved) return saved;
    let current: Configuration | null;
    try {current = await configuration.readIn(transaction, intent.conversationId);} catch (cause) {throw business(cause, operation, fence, signal, 'context-configuration-validate');}
    if ((current?.revision ?? 0n) !== intent.expectedRevision) throw business(new ContextSessionError('ConfirmationMismatch'), operation, fence, signal, 'context-configuration-validate');
    try {await transaction.run("insert into agent_context_configurations(conversation_id,revision,state_json,updated_at) values(?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%fZ','now')) on conflict(conversation_id) do update set revision=excluded.revision,state_json=excluded.state_json,updated_at=excluded.updated_at", intent.conversationId, intent.expectedRevision + 1n, Buffer.from(encodeCanonicalJsonValue(intent.state)).toString('utf8'));}
    catch (cause) {throw receipts.storage(operation, fence, 'context-configuration-write', cause);}
    return receipts.insert(transaction, identity, fence);
  }), signal);
}
