import {traceRuntimeError} from '../service-error.mts';
// Original service/evidence_matrix.rs. Pause only before BEGIN, then replay the owned validation prefix.
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {matrixValidationMatchesDecision, matrixRejectionV1Message, type MatrixValidationInputV1, type MatrixValidationDecisionV1} from '@research-assistant/workbench-backend-sdk/evidence-matrix';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {DataError} from '../../../data-interface/error.mts';
import {runMut as guarded} from '../../../data-interface/guarded-transaction.mts';
import {execute, MatrixError, MatrixSql, type MatrixRequest, type MatrixResult, type MatrixPolicy} from '../../literature-matrix/index.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
interface Observation {input: MatrixValidationInputV1; decision: MatrixValidationDecisionV1; origin: readonly [string, string] | null}
class Policy implements MatrixPolicy {
  readonly observations: Observation[] = []; cursor = 0;
  validate(input: MatrixValidationInputV1): void {const observation = this.observations[this.cursor]; if (observation === undefined) throw new MatrixError('Need', input); this.cursor++; const {input: prior, decision, origin} = observation;
    const fail = (code: string, message: string) => {const error = LiteratureTraceService.error(code, message); if (origin !== null) {error.instanceId = origin[0]; error.requestId = origin[1];} return new MatrixError('Technical', error);};
    if (!equal(prior, input)) throw fail('plugin_host_source_changed', '矩阵校验来源已变化，请重新载入。'); if (!matrixValidationMatchesDecision(input, decision)) throw fail('plugin_host_response_mismatch', '矩阵回复与当前校验阶段不匹配。'); if (decision.rejection !== null) throw fail('invalid_input', matrixRejectionV1Message(decision.rejection));
  }
}
async function worker<T>(run: () => Promise<T>, unsettled: () => NativeHostError): Promise<T> {const task = new OwnedTask(async () => {try {return {Ok: await run()} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw unsettled();} if ('Err' in result) throw result.Err; return result.Ok;}
export async function evidenceMatrix(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: MatrixRequest): Promise<MatrixResult> {const operation = randomUUID(); try {return await worker(() => matrixOwned(owner, database, key, request), () => LiteratureTraceService.error('matrix_operation_unsettled', '矩阵操作结果未确认，禁止自动重试；请重开后核对。'));} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key; cause.operationId = operation; throw cause;}}
async function matrixOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: MatrixRequest): Promise<MatrixResult> {
  owner.available(); const lifetime = await owner.doiOperations.read(); try {const sql = await worker(async () => {const accepted = await package_.acceptEvidenceMatrix(owner.catalog, key); try {return await MatrixSql.load(owner.catalog, accepted);} catch (cause) {throw traceRuntimeError(cause);}}, () => LiteratureTraceService.error('plugin_host_accept_failed', '矩阵资源核对任务未完成。'));
    if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。'); const slot = await owner.hostMutex.acquire(); try {owner.available(); let result; try {const host = await owner.ensureHost(key); result = {Ok: await runMatrix(owner, host, database, sql, request)} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;} return await owner.finishDomain(result);} finally {slot.release();}
  } finally {lifetime.release();}
}
async function runMatrix(owner: LiteratureTraceService, host: NativeHost, database: SharedDatabase, sql: MatrixSql, request: MatrixRequest): Promise<MatrixResult> {
  const before = host.requestIdentity(), policy = new Policy();
  for (let phase = 0; phase < 22; phase++) {owner.available(); const task = new OwnedTask(async () => {policy.cursor = 0; try {let guard; try {guard = await database.lock();} catch (cause) {throw ownerError(cause);} try {return await guarded(guard, async db => {let result; try {result = {Ok: await execute(sql, db, policy, structuredClone(request))} as const;} catch (cause) {if (!(cause instanceof MatrixError)) throw cause; result = {Err: cause} as const;} return {value: result, unknown: db.inTransaction || 'Err' in result && result.Err.needsRecovery()};});} finally {await guard.close();}} catch (cause) {if (!(cause instanceof MatrixError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw host.error('matrix_operation_unsettled', '矩阵执行结果未确认，禁止自动重试；请重开后核对。');}
    if ('Ok' in result) return result.Ok; const cause = result.Err;
    if (cause.kind === 'Need') {const input = cause.detail as MatrixValidationInputV1; owner.available(); let output; try {output = await host.catalogCall({kind: 'validateEvidenceMatrix', input: structuredClone(input)}, 60_000, owner.stopped.signal);} catch (error) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭矩阵校验。'); throw error;} if (output.kind !== 'evidenceMatrixValidation') throw host.error('plugin_host_response_mismatch', '矩阵回复种类不匹配。'); if (!matrixValidationMatchesDecision(input, output.decision)) throw host.error('plugin_host_response_mismatch', '矩阵回复与当前校验阶段不匹配。'); policy.observations.push({input, decision: output.decision, origin: host.requestIdentity()});}
    else {const error = cause.native(), identity = host.requestIdentity(); if (error.instanceId === null && identity !== null && !equal(identity, before)) {error.instanceId = identity[0]; error.requestId = identity[1];} throw error;}
  }
  throw host.error('plugin_host_response_mismatch', '矩阵校验超过原有有限阶段。');
}
function ownerError(cause: unknown): MatrixError {if (!(cause instanceof DataError)) throw cause; return cause.kind === 'Sql' ? new MatrixError('Database', cause.cause) : new MatrixError('Technical', LiteratureTraceService.error('storage_error', 'DATA_RUNTIME_UNAVAILABLE：矩阵数据拥有者未就绪，请重开后核对。'));}
