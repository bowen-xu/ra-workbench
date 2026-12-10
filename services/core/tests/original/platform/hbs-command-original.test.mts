/** Original hbs_commands.rs Core-note diagnostic contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {CommandError, identity, staticWorkerFailure} from '../../../src/hbs-commands.mts';
import {CommitSerde} from '../../../src/hbs-storage.mts';
import {object} from './service-original-fixture.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
test('production_boundary_is_closed_and_diagnostics_keep_request_identity', () => {
  const id = '00000000-0000-4000-8000-000000000186'; identity('note', id); assert.throws(() => identity('structured', id)); assert.throws(() => identity('text', id)); assert.throws(() => identity('note', '../../outside'));
  assert.deepEqual(CommandError.fromCause('MODEL_DRAFT_PENDING：草稿保留', 'req:1').toJSON(), {code: 'MODEL_DRAFT_PENDING', message: 'MODEL_DRAFT_PENDING：草稿保留', requestId: 'req:1'});
  assert.throws(() => CommitSerde.decode(encodeJsonValue({id: 'req', expectedVersion: 1n, saved: null, baseline: null, sql: 'unexpected'})));
});
test('static_worker_failure_keeps_core_identity_without_a_native_plugin', () => {
  const result = object(staticWorkerFailure('core-only-static:1').toJSON()); assert.equal(result.code, 'MODEL_STORAGE_ERROR'); assert.equal(result.requestId, 'core-only-static:1'); assert.equal(Object.hasOwn(result, 'nativeFailure'), false);
});
