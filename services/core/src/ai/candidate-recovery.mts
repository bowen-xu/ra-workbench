import type {BindValue} from '@appthreat/sqlite3';
// Original core/ai/candidate_recovery.rs. Physical recovery and immutable audits consume finite domain policy.
import {randomUUID} from 'node:crypto';
import {normalizeUuid} from '@research-assistant/agent-core/conversation';
import {integer as sqlInteger} from '../storage/sql-values.mts';
import type {CandidateRecoveryInputV1, CandidateRecoveryPolicyV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/recovery';
import {allArrays} from '../storage/positional-sql.mts';
import type {Connection} from '../storage/connection.mts';
import {StorageError} from '../storage/error.mts';
import {readTurnOutcome} from '../agent/repository/projection.mts';
const RECOVERY_VERSION = 1n;
export interface RecoveryStatements {readonly candidates: string; readonly targets: string; readonly runStage: string; readonly run: string; readonly attempt: string; readonly turn: string; readonly concept: string; readonly workflow: string; readonly audit: string}
interface CandidateRow {readonly candidateId: string; readonly runId: string; readonly taskKind: string; readonly candidateKind: string; readonly runStatus: string; readonly runErrorCode: string | null; readonly runErrorMessage: string | null; readonly providerId: string; readonly modelId: string; readonly contextSnapshotId: string | null; readonly scopeHash: string; readonly inputTokens: bigint | null; readonly outputTokens: bigint | null; readonly originalPayloadHash: string; readonly revisionPayloadHash: string; readonly payloadJson: string}
interface WorkflowTarget {readonly workflowId: string; readonly turnId: string; readonly attemptId: string; readonly attemptStatus: string; readonly attemptErrorCode: string | null; readonly attemptErrorMessage: string | null}
function database(cause: unknown): StorageError {return cause instanceof StorageError ? cause : new StorageError('Database', '', cause);}
function str(row: readonly unknown[], index: number): string {const value = row[index]; if (typeof value !== 'string') throw database(new Error('Invalid column type')); return value;}
function opt(row: readonly unknown[], index: number): string | null {return row[index] === null ? null : str(row, index);}
function int(row: readonly unknown[], index: number): bigint {try {return sqlInteger(row[index]);} catch (cause) {throw database(cause);}}
function optInt(row: readonly unknown[], index: number): bigint | null {return row[index] === null ? null : int(row, index);}
/** Duplicate id/error columns from the original fixed Native SQL require column-order rows. */
async function rows(db: Connection, sql: string, params: readonly BindValue[]): Promise<readonly (readonly unknown[])[]> {let statement; try {statement = await db.prepare(sql); return await allArrays(statement, params);} catch (cause) {throw database(cause);} finally {if (statement !== undefined) await statement.finalize();}}
export class StrandedCandidate {
  constructor(readonly record: CandidateRow) {}
  input(): CandidateRecoveryInputV1 {const row = this.record; return {taskKind: row.taskKind, candidateKind: row.candidateKind, originalPayloadHash: row.originalPayloadHash, revisionPayloadHash: row.revisionPayloadHash, payloadJson: row.payloadJson};}
  candidateId(): string {return this.record.candidateId;}
}
export async function sharedCandidateCompleted(connection: Connection, candidateId: string): Promise<boolean> {
  try {
    const tableExists = async (name: string) => int((await rows(connection, "select exists(select 1 from sqlite_master where type='table' and name=?1)", [name]))[0]!, 0) !== 0n;
    let mapping: readonly unknown[] | undefined;
    if (await tableExists('agent_paper_analysis_submissions')) mapping = (await rows(connection, `select conversation_id, turn_id
                 from agent_paper_analysis_submissions where candidate_id = ?1 limit 1`, [candidateId]))[0];
    if (mapping === undefined && await tableExists('agent_legacy_ai_run_bindings') && await tableExists('agent_submissions')) mapping = (await rows(connection, `select binding.conversation_id, submission.turn_id
                 from agent_legacy_ai_run_bindings binding
                 join agent_submissions submission
                   on submission.conversation_id = binding.conversation_id
                  and submission.request_id = binding.request_id
                 where binding.candidate_id = ?1 limit 1`, [candidateId]))[0];
    if (mapping === undefined) return true; let conversation: string, turn: string;
    try {conversation = normalizeUuid(str(mapping, 0)); turn = normalizeUuid(str(mapping, 1));} catch {throw database(new Error('Invalid query'));}
    return await readTurnOutcome(connection, conversation, turn) === 'completed';
  } catch (cause) {throw database(cause);}
}
export async function strandedCandidates(connection: Connection, statements: RecoveryStatements): Promise<StrandedCandidate[]> {
  return (await rows(connection, statements.candidates, [])).map(row => new StrandedCandidate({candidateId: str(row, 0), runId: str(row, 1), taskKind: str(row, 2), candidateKind: str(row, 3), runStatus: str(row, 4), runErrorCode: opt(row, 5), runErrorMessage: opt(row, 6), providerId: str(row, 7), modelId: str(row, 8), contextSnapshotId: opt(row, 9), scopeHash: str(row, 10), inputTokens: optInt(row, 11), outputTokens: optInt(row, 12), originalPayloadHash: str(row, 13), revisionPayloadHash: str(row, 14), payloadJson: str(row, 15)}));
}
export async function recoverCandidate(connection: Connection, candidate: StrandedCandidate, statements: RecoveryStatements, policy: CandidateRecoveryPolicyV1): Promise<void> {
  try {
    await connection.exec('BEGIN DEFERRED');
    try {const targets = await workflowTargets(connection, candidate, statements, policy), target = targets.length === 1 ? targets[0]! : null; await recoverRun(connection, candidate, statements); if (target !== null) await recoverWorkflow(connection, candidate, target, statements, policy); await recordRecovery(connection, candidate, target, targets.length, statements, policy); await connection.exec('COMMIT');}
    catch (cause) {try {await connection.exec('ROLLBACK');} catch { /* Original transaction Drop is best effort. */ } throw cause;}
  } catch (cause) {throw database(cause);}
}
async function workflowTargets(connection: Connection, candidate: StrandedCandidate, statements: RecoveryStatements, policy: CandidateRecoveryPolicyV1): Promise<WorkflowTarget[]> {
  const value = candidate.record; if (value.contextSnapshotId === null) return [];
  return (await rows(connection, statements.targets, [value.contextSnapshotId, value.providerId, value.modelId, policy.expectedWorkflowStatus, value.taskKind, value.runStatus, policy.runningWorkflowStatus]))
    .map(row => ({workflowId: str(row, 0), turnId: str(row, 1), attemptId: str(row, 2), attemptStatus: str(row, 3), attemptErrorCode: opt(row, 4), attemptErrorMessage: opt(row, 5)}));
}
async function recoverRun(tx: Connection, candidate: StrandedCandidate, statements: RecoveryStatements): Promise<void> {await tx.run(statements.runStage, [candidate.record.runId, candidate.record.revisionPayloadHash]); await tx.run(statements.run, [candidate.record.runId]);}
async function recoverWorkflow(tx: Connection, candidate: StrandedCandidate, target: WorkflowTarget, statements: RecoveryStatements, policy: CandidateRecoveryPolicyV1): Promise<void> {
  const value = candidate.record;
  await tx.run(statements.attempt, [target.attemptId, value.runId, value.candidateId, value.scopeHash, value.revisionPayloadHash, value.inputTokens, value.outputTokens]); await tx.run(statements.turn, [target.turnId, value.candidateId]);
  const hasConceptTurn = int((await rows(tx, statements.concept, [target.workflowId]))[0]!, 0) !== 0n;
  await tx.run(statements.workflow, [target.workflowId, hasConceptTurn ? policy.completionWithConcept : policy.completionWithoutConcept]);
}
async function recordRecovery(tx: Connection, candidate: StrandedCandidate, target: WorkflowTarget | null, targetCount: number, statements: RecoveryStatements, policy: CandidateRecoveryPolicyV1): Promise<void> {
  const value = candidate.record, recoveryKind = target === null ? 'run_only' : value.taskKind, reason = policy.recoveryReasons[targetCount === 0 ? 0 : targetCount === 1 ? 1 : 2];
  await tx.run(statements.audit, [randomUUID(), value.candidateId, value.runId, target?.workflowId ?? null, recoveryKind, reason, RECOVERY_VERSION, value.runStatus, value.runErrorCode, value.runErrorMessage, target?.attemptStatus ?? null, target?.attemptErrorCode ?? null, target?.attemptErrorMessage ?? null]);
}
export async function interruptSubmissions(db: Connection): Promise<void> {await db.exec(`         update agent_paper_analysis_submissions
         set terminal_status = 'interrupted',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where terminal_status is null
           and exists(
               select 1 from paper_analysis_turn_attempts attempt
               where attempt.id = agent_paper_analysis_submissions.attempt_id
                 and attempt.status = 'interrupted'
           );`);}
