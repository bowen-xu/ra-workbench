// Original DOI completion: short capture, pure Native decision and final readset recheck without a guard across the wait.
import {traceError} from '../../service-error.mts';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {CatalogItemRows} from '@research-assistant/workbench-backend-sdk/catalog';
import type {DoiTranslationV1, MetadataPreviewV1} from '@research-assistant/workbench-backend-sdk/doi-metadata';
import type {DatabaseGuard} from '../../../../data-interface/database.mts';
import {normalizedDoi} from '../../../../doi.mts';
import {captureItems} from '../../../literature-catalog/data.mts';
import * as storage from '../../../literature-doi/storage.mts';
import type {ImportJobsProgress} from '../../../literature-import-jobs/failure.mts';
import {NativeHostError} from '../../../native/diagnostics.mts';
import type {NativeHost} from '../../../native/transport.mts';
import {OwnedTask} from '../../../native/owned-task.mts';
import type {LiteratureTraceService} from '../../service.mts';
import {pinnedHost, progress, doiBlock, type DoiStorage} from '../doi.mts';
import {ownerError} from '../import-jobs.mts';
export interface CompleteDoi {readonly storage: DoiStorage; readonly key: string; readonly instance: string; readonly normalized: string; readonly itemId: string | null; readonly translation: DoiTranslationV1; readonly jobId: string; readonly resultId: string}
export async function completeDoi(owner: LiteratureTraceService, input: CompleteDoi): Promise<MetadataPreviewV1> {
  const slot = await owner.hostMutex.acquire(), before = owner.host?.requestIdentity() ?? null, phase = progress('candidate-read', input.jobId, input.resultId);
  try {
    let result;
    try {
      try {owner.available();} catch (cause) {throw phase.bind(cause);} let host; try {host = pinnedHost(owner, input.key, input.instance);} catch (cause) {throw phase.bind(cause);}
      if (input.storage.resources.packageKey() !== input.key || input.storage.jobs.packageKey() !== input.key) throw bind(host, phase.mismatch()); result = {Ok: await completeCurrent(owner, host, input)} as const;
    } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
    try {return await owner.finishDomain(result);} catch (cause) {throw clearPrevious(cause, before);}
  } finally {slot.release();}
}
type Completion = {kind: 'changed'; current: CatalogItemRows | null} | {kind: 'inserted'; preview: MetadataPreviewV1};
async function completeCurrent(owner: LiteratureTraceService, host: NativeHost, input: CompleteDoi): Promise<MetadataPreviewV1> {
  const deadline = performance.now() + 60_000, phase = progress('candidate-read', input.jobId, input.resultId); let current;
  try {current = await capture(input);} catch (cause) {throw bind(host, cause);} const id = randomUUID(); phase.phase = 'candidate-projection';
  for (;;) {
    const missing = current !== null && current.main.rows.length === 0, row = current?.main.rows[0]; let currentNormalizedDoi = '';
    if (row !== undefined) {if (row[12]?.kind !== 'text') throw bind(host, phase.mismatch()); currentNormalizedDoi = normalizedDoi(row[12].value);}
    const remaining = Math.max(0, deadline - performance.now()); if (remaining === 0) throw phase.bind(host.error('plugin_host_timeout', 'DOI候选准备超过原60秒期限；此操作不会自动重放。'));
    try {owner.available();} catch (cause) {throw phase.bind(bind(host, cause));} let prepared;
    try {try {prepared = await host.catalogCall({kind: 'doiPreview', input: {kind: 'candidate', id, importJobId: input.jobId, itemId: input.itemId, normalizedDoi: input.normalized, translation: input.translation, current, currentNormalizedDoi}}, remaining, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭DOI候选准备。'); throw cause;}} catch (cause) {throw phase.bind(cause);}
    if (prepared.kind !== 'doiPreview') throw bind(host, phase.mismatch()); const outcome = prepared.outcome; let preview: MetadataPreviewV1, rawPayload: string;
    if (outcome.status === 'rejected' && missing && outcome.code === 'not_found') throw phase.bind(host.error('not_found', outcome.message));
    if (outcome.status !== 'candidate' || missing) throw bind(host, phase.mismatch());
    const expected = {...input.translation.draft, id: input.itemId};
    if (outcome.preview.id !== id || outcome.preview.importJobId !== input.jobId || outcome.preview.itemId !== input.itemId || outcome.preview.sourceReference !== input.normalized || outcome.preview.sourceKind !== input.translation.sourceKind || !isDeepStrictEqual(outcome.preview.draft, expected) || !isDeepStrictEqual(outcome.preview.warnings, input.translation.warnings) || outcome.rawPayload !== input.translation.rawPayload) throw bind(host, phase.mismatch());
    preview = outcome.preview; rawPayload = outcome.rawPayload;
    try {owner.available();} catch (cause) {throw phase.bind(bind(host, cause));}
    const observed = current, task = new OwnedTask(async () => {
      const p = progress('candidate-recheck', input.jobId, input.resultId); let db; try {db = await input.storage.database.lock();} catch (cause) {return {Err: p.bind(ownerError(cause))} as const;}
      try {
        try {const actual = await readCurrent(db, input.storage, input.itemId, p); if (!isDeepStrictEqual(actual, observed)) return {Ok: {kind: 'changed', current: actual} as Completion} as const; await storage.insertCandidate(db, input.storage.resources, preview, rawPayload, input.resultId); return {Ok: {kind: 'inserted', preview} as Completion} as const;}
        catch (cause) {if (cause instanceof NativeHostError) return {Err: cause} as const; db.requireRecovery(); return {Err: unknown(input.jobId, input.resultId)} as const;}
      } finally {await db.close();}
    });
    let settled; try {settled = await task.take();} catch {throw bind(host, unknown(input.jobId, input.resultId));} if ('Err' in settled) throw bind(host, settled.Err);
    if (settled.Ok.kind === 'inserted') return settled.Ok.preview; current = settled.Ok.current;
  }
}
async function capture(input: CompleteDoi): Promise<CatalogItemRows | null> {
  const phase = progress('candidate-read', input.jobId, input.resultId);
  return doiBlock(async () => {let db; try {db = await input.storage.database.lock();} catch (cause) {throw phase.bind(ownerError(cause));} try {return await readCurrent(db, input.storage, input.itemId, phase);} finally {await db.close();}}, () => phase.bind(traceError('storage_error', 'DOI当前文献读取任务未完成。')));
}
async function readCurrent(db: DatabaseGuard, data: DoiStorage, itemId: string | null, phase: ImportJobsProgress): Promise<CatalogItemRows | null> {
  if (itemId === null) return null; let rows; try {rows = await captureItems(db.raw, data.catalog, [itemId]);} catch (cause) {throw phase.data(cause);} const current = rows[0]; if (rows.length !== 1 || current === undefined) throw phase.mismatch(); return current;
}
function unknown(jobId: string, resultId: string): NativeHostError {const phase = progress('candidate-write', jobId, resultId); phase.outcome = 'unknown'; phase.candidateInsertReturned = null; return phase.bind(traceError('storage_error', 'DOI候选写入任务未结算；结果未知，禁止自动重试。'));}
function bind(host: NativeHost, error: unknown): NativeHostError {if (!(error instanceof NativeHostError)) throw error; error.packageKey = host.packageKey(); const identity = host.requestIdentity(); if (identity !== null) {error.instanceId = identity[0]; error.requestId = identity[1];} return error;}
function clearPrevious(error: unknown, before: readonly [string, string] | null): NativeHostError {if (!(error instanceof NativeHostError)) throw error; if (before !== null && error.instanceId === before[0] && error.requestId === before[1]) error.requestId = null; return error;}
