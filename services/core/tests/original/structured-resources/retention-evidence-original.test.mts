/** Full original retention.rs and validation/evidence.rs quote diagnostic cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {preserve} from '../../../src/structured-resources/retention.mts';
import {validateQuote} from '../../../src/structured-resources/validation/evidence.mts';
import {object, failure} from '../platform/service-original-fixture.mts';
function errorText(action: () => unknown): string {const cause = failure(action); return cause instanceof Error ? cause.message : String(cause);}
test('regeneration_preserves_omitted_archived_fields_but_cannot_invent_inactive_structure', () => {
  const previous: JsonValue = {fields: [{field: 'method', status: 'not_found', statements: []}], retainedFields: [{field: 'question', status: 'filled', statements: [{id: 'old', text: '已有正文。'}]}]};
  const proposed: JsonValue = {fields: [{field: 'method', status: 'not_found', statements: []}]}; preserve({some: previous}, proposed); assert.deepEqual(object(proposed).retainedFields, object(previous).retainedFields);
  object(proposed).retainedFields = []; preserve({some: previous}, proposed); assert.deepEqual(object(proposed).retainedFields, object(previous).retainedFields);
  object(proposed).retainedFields = [{field: 'invented', status: 'not_found', statements: []}]; assert.throws(() => preserve({some: previous}, proposed));
});
test('distinguishes_missing_identity_from_mismatched_literal_quote', () => {
  const quote = {evidenceItemId: 'ev-page-7', quote: 'different'};
  assert.ok(errorText(() => validateQuote('claim_3', quote, [])).includes('不在当前字段允许'));
  assert.ok(errorText(() => validateQuote('claim_3', quote, ['Original text.'])).includes('ID "ev-page-7" 有效'));
  validateQuote('claim_3', {evidenceItemId: 'ev-page-7', quote: 'Original'}, ['Original text.']);
  const long = 'x'.repeat(10000), error = errorText(() => validateQuote('claim_3', {evidenceItemId: 'ev-page-7', quote: long}, ['y'.repeat(10000)]));
  assert.ok(error.includes('已截断')); assert.ok([...error].length < 1000); assert.equal(error.includes(long), false);
});
