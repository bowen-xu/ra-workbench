import {traceRuntimeError} from '../service-error.mts';
// Original service/derived_views.rs. Recheck ordered observations after each confirmed suspension.
import {traceError} from '../service-error.mts';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import type {DerivedValidationInputV1} from '@research-assistant/workbench-backend-sdk/derived-view';
import {derivedViewMatchesDecision, derivedRejectionV1Message, type DerivedViewInputV1, type DerivedViewDecisionV1} from '@research-assistant/workbench-backend-sdk/derived-view/manual';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {DataError} from '../../../data-interface/error.mts';
import {runMut as guarded} from '../../../data-interface/guarded-transaction.mts';
import {execute, DerivedError, DerivedSql, type DerivedPolicy, type DerivedRequest, type DerivedResult} from '../../literature-derived-view.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import * as package_ from '../../native/package.mts';
import type {LiteratureTraceService} from '../service.mts';
interface Observation {input: DerivedViewInputV1; decision: DerivedViewDecisionV1; origin: readonly [string, string] | null}
class Policy implements DerivedPolicy {
  readonly observations: Observation[] = []; cursor = 0;
  private decide(input: DerivedViewInputV1): DerivedViewDecisionV1 {const observation = this.observations[this.cursor]; if (observation === undefined) throw new DerivedError('Need', input); this.cursor++; const {input: prior, decision, origin} = observation; const fail = (code: string, message: string) => {const error = traceError(code, message); if (origin !== null) {error.instanceId = origin[0]; error.requestId = origin[1];} return new DerivedError('Technical', error);}; if (!equal(prior, input)) throw fail('plugin_host_source_changed', '派生视图校验来源已变化，请重新载入。'); if (!derivedViewMatchesDecision(input, decision)) throw fail('plugin_host_response_mismatch', '派生视图回复与当前阶段不匹配。'); return decision;}
  validate(input: DerivedValidationInputV1): void {const decision = this.decide({kind: 'validate', input}); if (decision.kind !== 'validated') throw new Error('decision family checked against input'); if (decision.rejection !== null) throw new DerivedError('InvalidInput', derivedRejectionV1Message(decision.rejection));}
  provenance(current: string, review: string): string {const decision = this.decide({kind: 'provenance', current, review}); if (decision.kind !== 'provenance') throw new Error('decision family checked against input'); return decision.value;}
}
async function worker<T>(run: () => Promise<T>, unsettled: () => NativeHostError): Promise<T> {const task = new OwnedTask(async () => {try {return {Ok: await run()} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw unsettled();} if ('Err' in result) throw result.Err; return result.Ok;}
export async function derivedViews(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: DerivedRequest): Promise<DerivedResult> {const operation = randomUUID(); try {return await worker(() => derivedOwned(owner, database, key, request), () => traceError('derived_operation_unsettled', '派生视图操作结果未确认，禁止自动重试；请重开后核对。'));} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key; cause.operationId = operation; throw cause;}}
async function derivedOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string, request: DerivedRequest): Promise<DerivedResult> {
  owner.available(); const lifetime = await owner.doiOperations.read(); try {const sql = await worker(async () => {const accepted = await package_.acceptDerivedViews(owner.catalog, key); try {return await DerivedSql.load(owner.catalog, accepted);} catch (cause) {throw traceRuntimeError(cause);}}, () => traceError('plugin_host_accept_failed', '派生视图资源核对任务未完成。')); if (process.platform === 'win32') throw traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
    if (request.kind === 'list') {const task = new OwnedTask(async () => {let guard; try {guard = await database.lock();} catch (cause) {return {Err: ownerError(cause)} as const;} try {return await guarded(guard, async db => {let result; try {result = {Ok: await execute(sql, db, new Policy(), request)} as const;} catch (cause) {if (!(cause instanceof DerivedError)) throw cause; result = {Err: cause} as const;} return {value: result, unknown: db.inTransaction};});} finally {await guard.close();}}); let result; try {result = await task.take();} catch {throw traceError('derived_view_read_failed', '派生视图读取任务未完成。');} if ('Err' in result) throw result.Err.native(); return result.Ok;}
    const slot = await owner.hostMutex.acquire(); try {owner.available(); let result; try {const host = await owner.ensureHost(key); result = {Ok: await runDerived(owner, host, database, sql, request)} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;} return await owner.finishDomain(result);} finally {slot.release();}
  } finally {lifetime.release();}
}
async function runDerived(owner: LiteratureTraceService, host: NativeHost, database: SharedDatabase, sql: DerivedSql, request: DerivedRequest): Promise<DerivedResult> {
  const before = host.requestIdentity(), policy = new Policy();
  for (let phase = 0; phase < 303; phase++) {owner.available(); const task = new OwnedTask(async () => {policy.cursor = 0; try {let guard; try {guard = await database.lock();} catch (cause) {throw ownerError(cause);} try {return await guarded(guard, async db => {let result; try {result = {Ok: await execute(sql, db, policy, structuredClone(request))} as const;} catch (cause) {if (!(cause instanceof DerivedError)) throw cause; result = {Err: cause} as const;} return {value: result, unknown: db.inTransaction || 'Err' in result && result.Err.needsRecovery()};});} finally {await guard.close();}} catch (cause) {if (!(cause instanceof DerivedError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw host.error('derived_operation_unsettled', '派生视图执行结果未确认，禁止自动重试；请重开后核对。');}
    if ('Ok' in result) return result.Ok; const cause = result.Err; if (cause.kind === 'Need') {const input = cause.detail as DerivedViewInputV1; owner.available(); let output; try {output = await host.catalogCall({kind: 'decideDerivedView', input: structuredClone(input)}, 60_000, owner.stopped.signal);} catch (error) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭派生视图校验。'); throw error;} if (output.kind !== 'derivedViewDecision') throw host.error('plugin_host_response_mismatch', '派生视图回复种类不匹配。'); if (!derivedViewMatchesDecision(input, output.decision)) throw host.error('plugin_host_response_mismatch', '派生视图回复与当前校验阶段不匹配。'); policy.observations.push({input, decision: output.decision, origin: host.requestIdentity()});}
    else {const error = cause.native(), identity = host.requestIdentity(); if (error.instanceId === null && identity !== null && !equal(identity, before)) {error.instanceId = identity[0]; error.requestId = identity[1];} throw error;}
  }
  throw host.error('plugin_host_response_mismatch', '派生视图校验超过原有有限阶段。');
}
function ownerError(cause: unknown): DerivedError {if (!(cause instanceof DataError)) throw cause; return cause.kind === 'Sql' ? new DerivedError('Database', cause.cause) : new DerivedError('Technical', traceError('storage_error', 'DATA_RUNTIME_UNAVAILABLE：派生视图数据拥有者未就绪，请重开后核对。'));}
