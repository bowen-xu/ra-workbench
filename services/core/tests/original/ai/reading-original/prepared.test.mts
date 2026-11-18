/** Six original paper_reading_shared_transport/prepared.rs cases, c54f796. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {ModelError} from '@research-assistant/agent-core/model';
import {migrateThrough} from '../../../../../../tests/integration/data-migration-original-fixture.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {SqliteConversationStore} from '../../../../src/agent/repository/sqlite-store.mts';
import {mapModelError, mapAiError, providerMessages, decodeImage, resolveSubmissionCompletion} from '../../../../src/ai/paper-reading-shared-transport/prepared.mts';
import {ProjectionSink} from '../../../../src/ai/paper-reading-shared-transport.mts';
import {AiError} from '../../../../src/ai/error.mts';

test('terminal_failure_preserves_the_model_cause_instead_of_unavailable', () => {
  for (const cause of [new ModelError('HttpAuthentication', 401), new ModelError('HttpAuthentication', 403),
    new ModelError('HttpRateLimited', 429), new ModelError('ConnectionFailed')]) {
    const error = mapModelError(cause), restored = mapAiError(error);
    assert.equal(restored.code, 'Model'); assert.deepEqual(restored.modelError, cause);
    assert.ok(error.userMessage().includes(cause.toString()));
  }
});
test('unsupported_output_is_a_response_failure_not_a_request_capability_failure', () => {
  const error = mapModelError(new ModelError('UnsupportedResponseType'));
  assert.equal(error.code(), 'invalid_response'); assert.ok(error.userMessage().includes('无法解析'));
  assert.ok(!error.userMessage().includes('模型 ID'));
});
test('canceled_shared_task_wins_over_a_dropped_result_channel', () => {
  assert.throws(() => resolveSubmissionCompletion('Canceled', null), error => {
    assert.ok(error instanceof AiError); assert.equal(error.code(), 'canceled'); return true;
  });
});
test('converts_legacy_input_without_losing_image_source_identity', () => {
  const messages = providerMessages({auditText: 'ignored', systemText: 'system', messages: [{role: 'User', text: 'inspect',
    images: [{contextItemId: 'P1-F2', contextText: 'figure', dataUrl: 'data:image/png;base64,iVBORw0KGgo='}]}]}, true);
  const system = messages[0]; assert.equal(system?.kind, 'system'); assert.ok(system?.kind === 'system' && system.text.includes('valid JSON'));
  const user = messages[1]; assert.equal(user?.kind, 'user'); assert.ok(user?.kind === 'user');
  const image = user.content[2]; assert.equal(image?.kind, 'image');
  assert.ok(image?.kind === 'image' && image.mediaType === 'image/png' && image.bytes.length > 0);
  assert.deepEqual(user.content[3], {kind: 'text', text: '[P1-F2]'});
});
test('rejects_non_png_or_malformed_data_urls', () => {
  // Original private unit-test access is intentionally a same-owner binding gate.
  assert.throws(() => decodeImage('data:image/jpeg;base64,AA=='));
  assert.throws(() => decodeImage('data:image/png;base64,not-base64'));
});
test('projection_sink_persists_normalized_events_to_shared_history', async () => {
  const db = await sqlite3.open(':memory:'); await migrateThrough(db, 67);
  try {
    const service = AgentSessionService.new(new SqliteConversationStore(db, 'Paper transport'));
    const conversationId = ConversationId.fromUuid(randomUUID()); await service.create(conversationId);
    const turnId = randomUUID(), itemId = randomUUID(), requestId = randomUUID();
    await service.commitPayloads(conversationId, requestId, [
      {type: 'turnStarted', taskKind: 'regular', turnId, contextSnapshotId: randomUUID(), model: {providerId: 'test', modelId: 'paper-test', revision: null}},
      {type: 'itemStarted', turnId, itemId, kind: {type: 'assistantMessage', phase: null}},
    ]);
    const sink = new ProjectionSink(null, {service, conversationId, requestId});
    await sink.emit({type: 'textDelta', turnId, itemId, text: 'shared event'});
    await sink.emit({type: 'itemCompleted', turnId, itemId});
    await sink.emit({type: 'turnFinished', turnId, outcome: 'completed'});
    const history = await service.readSince(conversationId, 0n, 20);
    assert.ok(history.items.some(event => {const payload = event.payload(); return payload.type === 'textDelta' && payload.text === 'shared event';}));
    assert.equal((await service.open(conversationId)).turn(turnId)?.outcome, 'completed');
  } finally {await db.close();}
});
