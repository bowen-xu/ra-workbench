// Original literature_doi/storage.rs. Borrowed Core I/O; no HTTP, Native call or added transaction.
import {randomUUID} from 'node:crypto';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {CatalogDraftSerde} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {MetadataPreviewV1} from '@research-assistant/workbench-backend-sdk/doi-metadata';
import type {ImportFinishStatesV1} from '@research-assistant/workbench-backend-sdk/import-jobs';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {writeOnConnection} from '../../data-interface/plugin-resources.mts';
import type {AcceptedDataResource} from '../data.mts';
import {createHeader} from '../literature-import-jobs/execute.mts';
import {ImportJobsProgress} from '../literature-import-jobs/failure.mts';
import type {ImportJobsResources} from '../literature-import-jobs/resources.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import type {DoiResources} from './resources.mts';
export async function createJob(db: DatabaseGuard, jobs: ImportJobsResources, sourceKind: string, normalized: string, raw: string): Promise<readonly [string, string]> {
  const progress = new ImportJobsProgress('header'), jobId = randomUUID(); progress.jobId = jobId;
  const ids = await createHeader(db, jobs, jobId, sourceKind, [[normalized, raw]], progress); progress.headerCommitted = true; const resultId = ids.pop(); if (resultId === undefined) throw progress.mismatch(); return [jobId, resultId];
}
export async function failJob(db: DatabaseGuard, jobs: ImportJobsResources, doi: DoiResources, jobId: string, resultId: string, message: string, states: ImportFinishStatesV1): Promise<void> {
  const p = progress('result-failed', jobId, resultId); if (jobs.packageKey() !== doi.packageKey()) throw p.mismatch(); p.outcome = 'statementFailed';
  try {await write(db, doi.resultFailed, [text(resultId), text(message)]);} catch (cause) {throw p.data(cause);} p.completedResultUpdates = 1n; p.outcome = 'returned'; p.phase = 'aggregate';
  let counts; try {counts = await jobs.read(db.raw, 'counts', [text(jobId)], 'firstRequired', ['Usize', 'Usize']);} catch (cause) {throw p.data(cause);}
  const row = counts.rows[0]; if (row?.length !== 2 || row[0]?.kind !== 'integer' || row[1]?.kind !== 'integer') throw p.mismatch(); const state = row[1].value === 0n ? states.noFailed : row[0].value === 0n ? states.noImported : states.mixed;
  p.phase = 'finish-update'; p.outcome = 'statementFailed'; try {await jobs.writeOnConnection(db.raw, 'finish', [text(jobId), text(state)]);} catch (cause) {throw p.data(cause);}
}
export async function insertCandidate(db: DatabaseGuard, doi: DoiResources, preview: MetadataPreviewV1, rawPayload: string, resultId: string): Promise<void> {
  const p = progress('candidate-codec', preview.importJobId, resultId); p.candidateId = preview.id; p.candidateInsertReturned = false;
  let draftJson; try {draftJson = Buffer.from(CatalogDraftSerde.encode(preview.draft)).toString('utf8');} catch (cause) {throw p.bind(NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'connector_error', `DOI 元数据请求失败：${cause}`));}
  p.phase = 'candidate-insert'; p.outcome = 'statementFailed'; p.candidateInsertReturned = null;
  try {await write(db, doi.candidateInsert, [text(preview.id), preview.itemId === null ? {kind: 'null', value: null} : text(preview.itemId), text(preview.sourceKind), text(preview.sourceReference), text(draftJson), text(rawPayload), text(resultId)]);} catch (cause) {throw p.data(cause);}
  p.candidateInsertReturned = true; p.phase = 'queued-update'; p.outcome = 'statementFailed'; try {await write(db, doi.jobQueued, [text(preview.importJobId)]);} catch (cause) {throw p.data(cause);}
}
function progress(phase: string, jobId: string, resultId: string): ImportJobsProgress {const progress = new ImportJobsProgress(phase); progress.jobId = jobId; progress.resultId = resultId; progress.headerCommitted = true; return progress;}
function text(value: string): DataValue {return {kind: 'text', value};}
function write(db: DatabaseGuard, resource: AcceptedDataResource, arguments_: DataValue[]): Promise<bigint> {return writeOnConnection(db.raw, resource, {id: resource.grant().id, version: resource.grant().version, arguments: arguments_});}
