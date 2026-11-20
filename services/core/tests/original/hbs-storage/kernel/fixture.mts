// Original hbs_storage/kernel_tests/fixture.rs, c54f796.
import assert from 'node:assert/strict';
import {AiError} from '../../../../src/ai/error.mts';
import type {AiEvidenceBundle} from '../../../../src/ai/candidate-contracts.mts';
import type {StructuredPolicy, ValidationSources} from '../../../../src/ai/structured-resource-validation.mts';
import {Flow, Failure, FailureCause, type DecisionOrigin} from '../../../../src/ai/structured-resource-validation/flow.mts';
import {BoundaryError, type HbsNeed, type HbsSources} from '../../../../src/hbs-storage/boundary.mts';
import {stringify, type Commit} from '../../../../src/hbs-storage/index.mts';
import {acceptedResponse, ReadingEvidence, seed} from '../test-sources.mts';
import {at, object, array, database, type Connection, type JsonValue} from '../fixture.mts';
import {observeSql} from '../../../../src/storage/sql-authorizer.mts';
export {database};
/** Same finite deny rule on the default worker and the original compatibility fixture. */
export async function denySql(db: Connection, action: number, argument1: string): Promise<void> {
  if (db.observe !== undefined) {await observeSql(db, [{action, argument1, decision: 'deny'}]); return;}
  assert.ok('authorizer' in db && typeof db.authorizer === 'function');
  db.authorizer({default: 'allow', deny: [{action, arg1: argument1}]});
}
export class Policy implements StructuredPolicy<HbsNeed> {
  calls = 0n; pauseAt: bigint | null = null; rejectAt: bigint | null = null; panic = false;
  validateEditableTemplate(value: JsonValue): JsonValue {return value;}
  validate(kind: string, value: JsonValue, evidence: AiEvidenceBundle): JsonValue {
    assert.equal(this.panic, false, 'synthetic HBS policy unwind'); const slot = this.calls++;
    if (this.pauseAt === slot) throw Flow.need({kind: 'structured', slot, input: {target: kind === 'portrait' ? 'portrait' : 'overview', candidateJson: stringify(value), evidence: evidence.items.map(item => ({citationKey: item.citationKey, quoteExact: item.quoteExact}))}} satisfies HbsNeed);
    if (this.rejectAt === slot) throw Flow.fail(new Failure(new AiError('Validation', {path: '$.original', message: '原拒绝'}), FailureCause.NativeRejection(origin())));
    return acceptedResponse(value);
  }
}
export class Sources implements HbsSources<HbsNeed, Policy> {
  ready = true; requires = 0n; readonly policy = new Policy(); readonly reading = new ReadingEvidence();
  policyOnly(): Policy {return this.policy;}
  require(): ValidationSources<HbsNeed, Policy> {this.requires++; if (!this.ready) throw Flow.need({kind: 'sources'} satisfies HbsNeed); return {policy: this.policy, reading: this.reading};}
  eagerValidationSources(): boolean {return false;} explicitSettlement(): boolean {return true;}
}
export function origin(): DecisionOrigin {return {packageKey: 'a'.repeat(64), instanceId: 'fixture-instance', nativeRequestId: 'fixture-decision'};}
export function body(): JsonValue {return {kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'generic_overview_v1', fields: ['research_question', 'approach', 'key_result', 'conclusion', 'limitation', 'open_question'].map(field => ({field, status: 'not_found', statements: []}))};}
export function seeded(db: Connection): Promise<[string, JsonValue]> {return seed(db, 'kernel-paper', body());}
export function request(before: JsonValue): Commit {
  const saved = structuredClone(at(before, 'saved')); array(object(saved).fields)[0] = {field: 'research_question', status: 'filled', statements: [{id: 's', text: 'candidate', epistemicRole: 'uncertain', evidenceItemIds: []}]};
  const version = at(before, 'version'); assert.equal(typeof version, 'bigint'); return {id: 'kernel-request', expectedVersion: version as bigint, saved, baseline: structuredClone(at(before, 'baseline'))};
}
export function checkpoint(snapshot: JsonValue, content: JsonValue): JsonValue {return {format: 1n, kind: 'structured', observed: snapshot, content, ancestor: at(snapshot, 'saved'), reviewAncestor: at(snapshot, 'saved'), baselineAncestor: at(snapshot, 'baseline'), ordinary: []};}
export function assertRejected(error: unknown, prefix: string): void {
  assert.ok(error instanceof BoundaryError && error.kind === 'failure', 'expected original refusal'); const f = error.failure;
  assert.ok(f.failure.error.startsWith(prefix), f.failure.error); assert.equal(f.outcome, 'rolledBack'); assert.equal(f.failure.cause.kind, 'nativeRejection');
  if (f.failure.cause.kind !== 'nativeRejection') assert.fail('decision origin lost'); assert.deepEqual(f.failure.cause.origin, origin());
}
