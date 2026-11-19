import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AiError} from '../../src/ai/error.mts';
import {TemplateFacts} from '../../src/ai/template-facts.mts';
import {StorageError} from '../../src/storage/error.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {resourceFixture, legacyFixture, workflowReply, workflowRequest, profile, rejected} from './analysis-workflow-test-fixture.mts';

test('resource template follows two finite decisions and rechecks all facts before returning', async t => {
  const f = await resourceFixture(t), expected = profile(f.reference), observed: string[] = [];
  f.respond(async input => {const value = workflowRequest(input); assert.equal(value.kind, 'template'); if (value.kind !== 'template') return assert.fail(); observed.push(value.input.kind); return workflowReply(input, {kind: 'template', decision: value.input.kind === 'resourceContent' ? {kind: 'resolved', profile: expected} : {kind: 'verified'}});});
  assert.deepEqual(await f.owner.resolveAnalysisTemplate(f.store, f.key, 'paper', f.reference), expected);
  assert.deepEqual(observed, ['resourceBinding', 'resourceContent']); assert.equal(f.held(), 0);
});

test('legacy template retains availability, identity, content and the original content DTO tag', async t => {
  const f = await legacyFixture(t), expected = profile(f.reference), observed: string[] = [];
  f.respond(async input => {const value = workflowRequest(input); assert.equal(value.kind, 'template'); if (value.kind !== 'template') return assert.fail(); observed.push(value.input.kind); if (value.input.kind === 'legacyContent') {assert.equal(value.input.currentRevision, f.candidate.currentRevision); assert.deepEqual(value.input.reference, f.reference);} return workflowReply(input, {kind: 'template', decision: value.input.kind === 'legacyContent' ? {kind: 'resolved', profile: expected} : {kind: 'verified'}});});
  assert.deepEqual(await f.owner.resolveAnalysisTemplate(f.store, f.key, 'paper', f.reference), expected);
  assert.deepEqual(observed, ['legacyAvailability', 'legacyIdentity', 'legacyContent']); assert.equal(f.held(), 0);
});

test('template recheck rejects changed selection after a guard-free Native wait', async t => {
  const f = await resourceFixture(t);
  f.respond(async input => {assert.equal(f.held(), 0); await f.db.run('UPDATE template_capture SET revision=revision+1'); return workflowReply(input, {kind: 'template', decision: {kind: 'verified'}});});
  const error = await rejected(() => f.owner.resolveAnalysisTemplate(f.store, f.key, 'paper', f.reference));
  assert.ok(error instanceof AiError); assert.equal(error.kind, 'NativeWorkflow'); assert.match(error.userMessage(), /plugin_host_source_changed/u); assert.match(error.userMessage(), /request=1/u); assert.equal(f.calls.length, 1); assert.equal(f.held(), 0);
});

test('template rejection retains original invalid-input code and observed Native identity', async t => {
  const f = await resourceFixture(t);
  f.respond(async input => workflowReply(input, {kind: 'template', decision: {kind: 'rejected', error: {kind: 'invalidInput', message: 'synthetic template rejection'}}}));
  const error = await rejected(() => f.owner.resolveAnalysisTemplate(f.store, f.key, 'paper', f.reference));
  assert.ok(error instanceof AiError); assert.equal(error.code(), 'invalid_input'); assert.match(error.userMessage(), /synthetic template rejection/u); assert.match(error.userMessage(), /request=1/u); assert.equal(f.calls.length, 1);
});

test('template capture maps unexpected worker failure while retaining package and releasing SQL', async t => {
  const f = await resourceFixture(t); t.mock.method(TemplateFacts.prototype, 'readingTemplate', async () => {throw Symbol('capture unwind');});
  const error = await rejected(() => f.owner.resolveAnalysisTemplate(f.store, f.key, 'paper', f.reference));
  assert.ok(error instanceof AiError); assert.equal(error.kind, 'NativeWorkflow'); assert.match(error.userMessage(), /plugin_host_source_worker_unsettled/u); assert.match(error.userMessage(), new RegExp('package=' + f.key)); assert.equal(f.held(), 0); assert.equal(f.calls.length, 0);
});

test('template capture preserves known AI failure and converts original StorageError separately', async t => {
  const f = await resourceFixture(t), original = new AiError('InvalidInput', 'synthetic source failure');
  const read = t.mock.method(TemplateFacts.prototype, 'readingTemplate', async () => {throw original;});
  assert.equal(await rejected(() => f.owner.resolveAnalysisTemplate(f.store, f.key, 'paper', f.reference)), original); read.mock.restore();
  const storage = new StorageError('DataInterface', '', new DataError('Pair')); t.mock.method(f.store, 'connection', async () => {throw storage;});
  const error = await rejected(() => f.owner.resolveAnalysisTemplate(f.store, f.key, 'paper', f.reference)); assert.ok(error instanceof AiError); assert.equal(error.kind, 'Storage'); assert.equal(error.detail, storage); assert.equal(f.calls.length, 0);
});

test('template capture retains a real SQLite failure as Database rather than an unsettled worker', async t => {
  const f = await legacyFixture(t); await f.db.exec('DROP TABLE ai_review_decisions');
  f.respond(async input => workflowReply(input, {kind: 'template', decision: {kind: 'verified'}}));
  const error = await rejected(() => f.owner.resolveAnalysisTemplate(f.store, f.key, 'paper', f.reference));
  assert.ok(error instanceof AiError); assert.equal(error.kind, 'Database'); assert.ok(error.databaseError && 'code' in error.databaseError); assert.equal(error.databaseError.code, 'SQLITE_ERROR');
  assert.equal(f.calls.length, 1); assert.equal(f.held(), 0); assert.equal(error.userMessage().includes('ai_review_decisions'), false);
});
