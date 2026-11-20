// Original core/hbs_storage/test_sources.rs accepted/rejected Core policy fixtures, c54f796.
import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs';
import {CandidatePayloadSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {UnreviewedSelectionInputV1} from '@research-assistant/workbench-backend-sdk/review-selection';
import {readShape, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {SnapshotEvidenceRow} from '../../../src/ai/paper-reading-contracts.mts';
import type {AiEvidenceBundle} from '../../../src/ai/candidate-contracts.mts';
import {AiError} from '../../../src/ai/error.mts';
import {SourceReadFailure, type StructuredPolicy, type ValidationSources, type ReadingValidationEvidence} from '../../../src/ai/structured-resource-validation.mts';
import {Flow, Failure} from '../../../src/ai/structured-resource-validation/flow.mts';
import {BoundaryError, type HbsSources} from '../../../src/hbs-storage/boundary.mts';
import {commitWith, type Commit, parse, field} from '../../../src/hbs-storage/index.mts';
import * as preservation from '../../../src/hbs-storage/preservation.mts';
import * as structured from '../../../src/structured-resources/index.mts'; import * as structuredHbs from '../../../src/structured-resources/hbs.mts';
import {at, object, value, type Connection} from './fixture.mts';
const fixtureRoot = new URL(import.meta.url.endsWith('.mts') ? '../../../../../tests/fixtures/' : '../../../../../../tests/fixtures/', import.meta.url);
const fixture = (file: string): string => readFileSync(new URL(file, fixtureRoot), 'utf8');
export function acceptedResponse(value: JsonValue): JsonValue {return writeShape(CandidatePayloadSerde.shape, readShape(CandidatePayloadSerde.shape, value));}
export function unreviewedSelection(input: UnreviewedSelectionInputV1): string[] {
  const cases = parse(fixture('review-selection-v1/cases.json')); assert.ok(Array.isArray(cases));
  const expected = {pending: input.pendingFieldIds, protected: input.protectedFieldIds, reviewed: input.reviewedFieldIds};
  const observed = cases.find(item => {try {assert.deepEqual(at(item, 'input'), expected); return true;} catch {return false;}}); assert.ok(observed, 'missing authored selection response');
  const selected = at(observed, 'selected'); assert.ok(Array.isArray(selected) && selected.every(item => typeof item === 'string')); return selected as string[];
}
export class Policy implements StructuredPolicy<never> {
  constructor(readonly rejectedValue: readonly [JsonValue, string, string] | null = null) {}
  validateEditableTemplate(value: JsonValue): JsonValue {return value;}
  validate(_kind: string, value: JsonValue, _evidence: AiEvidenceBundle): JsonValue {
    if (this.rejectedValue !== null) {const [rejected, path, message] = this.rejectedValue; const kind = field(rejected, 'kind'); if (kind !== undefined) assert.deepEqual(field(value, 'kind') ?? null, kind); throw Flow.original(new AiError('Validation', {path, message}));}
    return acceptedResponse(value);
  }
  selectUnreviewed(input: UnreviewedSelectionInputV1): string[] {return unreviewedSelection(input);}
}
export class ReadingEvidence implements ReadingValidationEvidence {
  async snapshotHash(db: Connection, snapshot: string, paper: string): Promise<string | null> {
    try {const row = await db.get(fixture('native-resources-v1/literature/reading-evidence-snapshot-hash.v1.sql'), [snapshot, paper]) as Record<string, unknown> | undefined; if (row === undefined) return null; const hash = Object.values(row)[0]; assert.equal(typeof hash, 'string'); return hash as string;} catch {throw SourceReadFailure.static();}
  }
  async snapshotEvidenceRows(db: Connection, snapshot: string): Promise<SnapshotEvidenceRow[]> {
    try {const rows = await db.all(fixture('native-resources-v1/literature/reading-evidence-snapshot-rows.v1.sql'), [snapshot]) as Record<string, unknown>[];
      return rows.map(row => {const [item, attachment, hash, page, content, attachmentHash] = Object.values(row); assert.equal(typeof item, 'string'); assert.equal(typeof attachment, 'string'); assert.equal(typeof hash, 'string'); assert.ok(typeof page === 'number' || typeof page === 'bigint'); assert.equal(typeof content, 'string'); assert.equal(typeof attachmentHash, 'string'); return [item, attachment, hash, toI64(page), content, attachmentHash] as SnapshotEvidenceRow;});
    } catch {throw SourceReadFailure.static();}
  }
  async validationLatestSnapshot(db: Connection, paper: string): Promise<string | null> {
    try {const row = await db.get(fixture('native-resources-v1/literature/reading-evidence-validation-latest.v1.sql'), [paper]) as Record<string, unknown> | undefined; if (row === undefined) return null; const snapshot = Object.values(row)[0]; assert.equal(typeof snapshot, 'string'); return snapshot as string;} catch {throw SourceReadFailure.static();}
  }
}
export class Sources implements HbsSources<never, Policy> {
  readonly reading = new ReadingEvidence();
  constructor(readonly policy = new Policy()) {}
  static rejecting(value: JsonValue): Sources {return Sources.rejectingAt(value, '$', 'synthetic structured domain rejection');}
  static rejectingAt(value: JsonValue, path: string, message: string): Sources {return new Sources(new Policy([value, path, message]));}
  policyOnly(): Policy {return this.policy;} require(): ValidationSources<never, Policy> {return {policy: this.policy, reading: this.reading};}
  eagerValidationSources(): boolean {return false;} explicitSettlement(): boolean {return true;}
}
const staticError = (value: unknown): value is string | Error => typeof value === 'string' || value instanceof Error;
function rethrowStatic(cause: string | Error): never {throw typeof cause === 'string' ? new Error(cause) : cause;}
async function staticBoundary<T>(operation: () => Promise<T>): Promise<T> {
  try {return await operation();} catch (error) {
    if (BoundaryError.isStatic(error, staticError)) rethrowStatic(error.intoStatic());
    if (Flow.isStatic(error, staticError)) rethrowStatic(error.intoStatic());
    throw error;
  }
}
/** Original structured_resources/hbs.rs cfg(test) seed_with, kept with test sources. */
async function seedWith(sources: Sources, db: Connection, paper: string, body: JsonValue): Promise<[string, JsonValue]> {
  let resource: structured.Resource;
  try {
    await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','HBS synthetic reading','now','now') on conflict(id) do nothing", [paper]);
    await structured.ensurePaperResources(db, paper);
    resource = await structured.findByPaper(db, paper, 'structuredReading');
  } catch (cause) {throw Flow.original(cause instanceof Error ? cause.message : String(cause));}
  if (resource.content !== null) {
    try {return [resource.id, await structuredHbs.readFailure(db, resource.id)];}
    catch (cause) {if (cause instanceof Failure) throw Flow.fail(cause); throw cause;}
  }
  try {await db.exec('BEGIN DEFERRED');} catch (cause) {throw Flow.original(String(cause));}
  try {
    const result = await structuredHbs.commitWith(sources, db, resource.id, resource.revision, structuredClone(body), body);
    try {await db.exec('COMMIT');} catch (cause) {throw Flow.original(String(cause));}
    return [resource.id, result];
  } catch (cause) {try {await db.exec('ROLLBACK');} catch {/* Original Transaction Drop best effort. */} throw cause;}
}
export function seed(db: Connection, paper: string, body: JsonValue): Promise<[string, JsonValue]> {return staticBoundary(() => seedWith(new Sources(), db, paper, body));}
export function commit(db: Connection, kind: string, id: string, request: Commit): Promise<JsonValue> {return staticBoundary(() => commitWith(new Sources(), db, kind, id, request));}
export function preservationRead(db: Connection, kind: string, id: string): Promise<JsonValue> {return staticBoundary(() => preservation.readWith(new Sources(), db, kind, id));}
export function preservationSave(db: Connection, kind: string, id: string, checkpoint: JsonValue): Promise<JsonValue> {return staticBoundary(() => preservation.saveWith(new Sources(), db, kind, id, checkpoint));}
export const write = (db: Connection, input: structured.WriteDraft): Promise<structured.WriteResult> => staticBoundary(() => structured.writeWith(new Sources(), db, input));
export const review = (db: Connection, input: structured.ReviewDraft): Promise<structured.Resource> => staticBoundary(() => structured.reviewWith(new Sources(), db, input, structured.ReviewRoute.Static));
export const adopt = (db: Connection, input: structured.AdoptionDraft): Promise<structured.Resource> => staticBoundary(() => structured.adoptTemplateWith(new Sources(), db, input));
export const restore = (db: Connection, input: structured.HistoryDraft): Promise<structured.Resource> => staticBoundary(() => structured.restoreHistoryWith(new Sources(), db, input, structured.ReviewRoute.Static));
export const patch = (db: Connection, input: structured.PatchDraft): Promise<structured.WriteResult> => staticBoundary(() => structured.patchWith(new Sources(), db, input));
