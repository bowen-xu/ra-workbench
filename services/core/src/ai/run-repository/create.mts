// Original core/ai/run_repository/create.rs. Preserve guarded uncertainty and preselected identities.
import {createHash, randomUUID} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {AiTaskSpecDraftSerde} from '@research-assistant/workbench-backend-sdk/generation';
import type {Connection} from '../../storage/connection.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guardedRun} from '../../data-interface/guarded-transaction.mts';
import {SafeDatabaseError} from '../../runtime-plugins/native/safe-database-error.mts';
import {OwnedTransaction, type Outcome} from '../../hbs-storage/boundary.mts';
import type {PaperGenerationSource} from '../paper-generation-admission.mts';
import type {GenerationPolicySource} from '../generation-policy.mts';
import type {JsonCredentialStore} from '../credential.mts';
import type {AiRun, AiTaskPreview, AiTaskSpecDraft} from '../model.mts';
import {AiError} from '../error.mts';
import {aiTaskRegistry} from '../task-registry.mts';
import {previewTask} from './preview.mts';
import {validateRetryCandidate} from '../overview-retry-repository.mts';
import {insertRunRecords} from './create/records.mts';
const CLOUD_CONSENT_VERSION = 'ai-cloud-consent-v1', NIL = '00000000-0000-0000-0000-000000000000';
type SharedSubmission = readonly [string, string] | null;
interface ResolvedModel {readonly providerId: string; readonly modelId: string; readonly reasoningEffort: string | null; readonly isCloud: boolean}
export class RunCreateIdentities {
  readonly scopeItems: readonly string[]; readonly conversationCandidate: string; readonly request: string;
  private readonly intent: Uint8Array; private resolvedModel: ResolvedModel | null = null;
  constructor(draft: AiTaskSpecDraft, readonly run: string, sharedSubmission: SharedSubmission) {
    if (run === NIL || draft.scopeItems.length > 32) throw new AiError('InvalidInput', 'AI 运行身份或范围无效');
    this.scopeItems = draft.scopeItems.map(() => randomUUID()); this.conversationCandidate = randomUUID(); this.request = randomUUID(); this.intent = intentHash(draft, sharedSubmission);
  }
  validate(draft: AiTaskSpecDraft, sharedSubmission: SharedSubmission): void {
    const ids = [this.run, this.conversationCandidate, this.request, ...this.scopeItems];
    if (this.scopeItems.length !== draft.scopeItems.length || ids.some(id => id === NIL) || new Set(ids).size !== ids.length) throw new AiError('InvalidInput', 'AI 运行身份或范围无效');
    if (!Buffer.from(this.intent).equals(intentHash(draft, sharedSubmission))) throw new AiError('InvalidInput', 'AI 运行请求已变化，请重新准备');
  }
  bindModel(preview: AiTaskPreview): void {
    const resolved = {providerId: preview.providerId, modelId: preview.modelId, reasoningEffort: preview.reasoningEffort, isCloud: preview.isCloud};
    if (this.resolvedModel !== null && (this.resolvedModel.providerId !== resolved.providerId || this.resolvedModel.modelId !== resolved.modelId || this.resolvedModel.reasoningEffort !== resolved.reasoningEffort || this.resolvedModel.isCloud !== resolved.isCloud)) throw new AiError('InvalidInput', 'AI 模型配置已变化，请重新准备');
    this.resolvedModel ??= resolved;
  }
}
function intentHash(draft: AiTaskSpecDraft, sharedSubmission: SharedSubmission): Uint8Array {
  try {return createHash('sha256').update(encodeJsonValue({version: 1, draft: writeShape(AiTaskSpecDraftSerde.shape, draft), shared_submission: sharedSubmission === null ? null : [...sharedSubmission]})).digest();}
  catch {throw new AiError('InvalidInput', 'AI 运行请求无法准备');}
}
function fromDatabase(cause: unknown): AiError {return cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
export async function insertRunGuarded(source: PaperGenerationSource, policy: GenerationPolicySource, connection: DatabaseGuard, credentials: JsonCredentialStore, draft: AiTaskSpecDraft, sharedSubmission: SharedSubmission): Promise<AiRun> {
  const identities = new RunCreateIdentities(draft, randomUUID(), sharedSubmission), runId = identities.run;
  if (connection.raw.inTransaction) {connection.requireRecovery(); throw creationUnknown(runId, 'begin', 'sql_transaction_already_open', null, null);}
  const result = await guardedRun(connection, db => insertRunGuardedTransaction(source, policy, db, credentials, draft, sharedSubmission, identities));
  if (!result.ok) throw result.error; return result.value;
}
function insertRunGuardedTransaction(source: PaperGenerationSource, policy: GenerationPolicySource, connection: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft, sharedSubmission: SharedSubmission, identities: RunCreateIdentities): Promise<{readonly value: Outcome<AiRun, AiError>; readonly unknown: boolean}> {
  return settleRunTransaction(connection, identities.run, tx => insertRunIn(source, policy, tx, credentials, draft, sharedSubmission, identities));
}
async function settleRunTransaction(connection: Connection, runId: string, operation: (tx: Connection) => Promise<AiRun>): Promise<{readonly value: Outcome<AiRun, AiError>; readonly unknown: boolean}> {
  let tx: OwnedTransaction;
  try {tx = await OwnedTransaction.begin(connection);} catch (cause) {return connection.inTransaction ? {value: {ok: false, error: creationUnknown(runId, 'begin', 'sql_begin_failed', cause, null)}, unknown: true} : {value: {ok: false, error: fromDatabase(cause)}, unknown: false};}
  tx.ignoreDrop(); let run: AiRun;
  try {run = await operation(tx.connection);} catch (error) {
    const cause = fromDatabase(error); let rollbackError: unknown = null; try {await tx.rollback();} catch (failure) {rollbackError = failure;}
    if (rollbackError !== null || connection.inTransaction) return {value: {ok: false, error: creationUnknown(runId, 'rollback', rollbackError !== null ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollbackError, cause.code())}, unknown: true};
    return {value: {ok: false, error: cause}, unknown: false};
  }
  try {await tx.commit();} catch (cause) {
    let cleanupFailed = false;
    if (connection.inTransaction) {try {await connection.exec('rollback'); cleanupFailed = connection.inTransaction;} catch {cleanupFailed = true;}}
    return {value: {ok: false, error: creationUnknown(runId, 'commit', cleanupFailed ? 'sql_commit_unknown_cleanup_failed' : 'sql_commit_outcome_unknown', cause, null)}, unknown: true};
  }
  if (connection.inTransaction) return {value: {ok: false, error: creationUnknown(runId, 'commit', 'sql_commit_left_transaction_open', null, null)}, unknown: true};
  return {value: {ok: true, value: run}, unknown: false};
}
function creationUnknown(runId: string, phase: string, safeCause: string, cause: unknown, priorCode: string | null): AiError {
  const safe = cause === null ? null : SafeDatabaseError.sql(phase, cause);
  return new AiError('RunCreationUnknown', {runId, phase, safeCause, priorCode, sqliteCode: safe?.sqliteCode ?? null, sqliteExtendedCode: safe?.sqliteExtendedCode ?? null});
}
export async function insertRunIn(source: PaperGenerationSource, policy: GenerationPolicySource, tx: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft, sharedSubmission: SharedSubmission, identities: RunCreateIdentities): Promise<AiRun> {
  identities.validate(draft, sharedSubmission); const preview = bindConfirmedPreview(draft, identities, await previewTask(policy, tx, credentials, draft));
  const retry = draft.taskKind === 'paper_overview' ? await validateRetryCandidate(policy, tx, draft, preview.scopeItems[0]!) : null;
  return insertRunRecords(source, tx, draft, sharedSubmission, identities, preview, retry?.[0] ?? null);
}
const LEGACY_SHARED_TASKS = new Set(['selection_explanation', 'reference_extraction', 'matrix_synthesis', 'paper_profile_classification', 'paper_overview', 'paper_suggestions']);
export function usesSharedAgentCompatibility(taskKind: string): boolean {
  const registered = aiTaskRegistry.usesSharedAgentCompatibility(taskKind);
  return registered !== undefined ? registered : LEGACY_SHARED_TASKS.has(taskKind);
}
function bindConfirmedPreview(draft: AiTaskSpecDraft, identities: RunCreateIdentities, preview: AiTaskPreview): AiTaskPreview {
  if (draft.confirmedScopeHash !== preview.scopeHash) throw new AiError('InvalidInput', '任务范围已变化，请重新确认外发预览');
  if (preview.isCloud && draft.cloudConsentVersion !== CLOUD_CONSENT_VERSION) throw new AiError('InvalidInput', '启动云端任务前必须确认本次外发范围');
  identities.bindModel(preview); return {...preview, scopeItems: preview.scopeItems.map((item, index) => index < identities.scopeItems.length ? {...item, id: identities.scopeItems[index]!} : item)};
}
export async function insertPreparedRunGuarded(connection: DatabaseGuard, draft: AiTaskSpecDraft, sharedSubmission: SharedSubmission, identities: RunCreateIdentities, prepare: (db: Connection) => Promise<AiTaskPreview>, conversation: PaperGenerationSource): Promise<AiRun> {
  if (connection.raw.inTransaction) {connection.requireRecovery(); throw creationUnknown(identities.run, 'begin', 'sql_transaction_already_open', null, null);}
  const result = await guardedRun(connection, db => settleRunTransaction(db, identities.run, async tx => {
    identities.validate(draft, sharedSubmission); const preview = bindConfirmedPreview(draft, identities, await prepare(tx));
    return insertRunRecords(conversation, tx, draft, sharedSubmission, identities, preview, null);
  }));
  if (!result.ok) throw result.error; return result.value;
}

// Same Core bindings used by the original in-module regression tests.
export {bindConfirmedPreview};
