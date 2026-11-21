/** Entire original embedding_tests.rs isolated configuration/cancellation fixture. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EmbeddingAccess, EmbeddingCallError, type PreparedEmbedding} from '../../../../src/ai/embedding.mts';
import {record} from '../../serde-value.mts';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import {CancellationSignal} from '../../../../src/ai/provider/cancellation.mts';
import {database} from './candidate-fixture.mts';
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'core-embedding-')), credentials = JsonCredentialStore.fromPath(join(root, 'credentials.json'));
  await credentials.set('qwen-embedding', 'synthetic-embedding-fixture-key'); const connection = await database();
  await connection.run("update ai_provider_settings set enabled=1,\n             base_url='https://dashscope.aliyuncs.com/compatible-mode/v1',\n             model_id='text-embedding-v4', timeout_ms=30000\n             where provider_id='qwen-embedding'");
  const access = EmbeddingAccess.forTest(credentials, {async respond() {assert.fail('original embedding fixture must stop before provider dispatch');}});
  return {root, credentials, connection, access, async [Symbol.asyncDispose]() {await connection.close(); await rm(root, {recursive: true, force: true});}};
}
/** Original same-module cfg(test) observation of the actual frozen configuration. */
function configuration(prepared: PreparedEmbedding): Record<string, unknown> {
  const value: unknown = Reflect.get(prepared, 'configuration'); return record(value);
}
const configurationError = (error: unknown) => error instanceof EmbeddingCallError && error.kind === 'Configuration';
test('prepares_from_the_callers_transaction_and_keeps_its_frozen_configuration', async () => {
  await using f = await fixture(); await f.connection.exec('BEGIN');
  await f.connection.run("update ai_provider_settings set model_id='transaction-model', timeout_ms=7000\n             where provider_id='qwen-embedding'");
  const prepared = await f.access.prepareIn(f.connection); assert.equal(prepared.providerId(), 'qwen-embedding'); assert.equal(prepared.modelId(), 'transaction-model'); assert.equal(configuration(prepared).timeoutMs, 7000n);
  await f.connection.exec('ROLLBACK'); const next = await f.access.prepareIn(f.connection); assert.equal(next.modelId(), 'text-embedding-v4'); assert.equal(configuration(next).timeoutMs, 30000n);
  assert.equal(prepared.modelId(), 'transaction-model'); assert.equal(configuration(prepared).timeoutMs, 7000n);
});
test('rejects_disabled_settings_and_missing_credentials_without_returning_them', async () => {
  await using f = await fixture(); await f.connection.run("update ai_provider_settings set enabled=0 where provider_id='qwen-embedding'");
  await assert.rejects(f.access.prepareIn(f.connection), configurationError); await f.connection.run("update ai_provider_settings set enabled=1 where provider_id='qwen-embedding'");
  await f.credentials.delete('qwen-embedding'); await assert.rejects(f.access.prepareIn(f.connection), configurationError);
});
test('cancellation_uses_the_existing_provider_without_sending_a_request', async () => {
  await using f = await fixture(); const prepared = await f.access.prepareIn(f.connection), cancellation = new CancellationSignal(); cancellation.cancel();
  await assert.rejects(prepared.embed(['synthetic input'], 1024n, cancellation), error => error instanceof EmbeddingCallError && error.kind === 'Provider' && error.providerError?.kind === 'Canceled');
});
test('retains_existing_input_limits_and_provider_validation_before_cancellation', async () => {
  await using f = await fixture(); const cancellation = new CancellationSignal(); cancellation.cancel();
  for (const [inputs, dimension] of [[[], 1024n], [Array(21).fill('input'), 1024n], [[''], 1024n], [['input'], 0n], [['input'], 4097n]] as const) {
    const prepared = await f.access.prepareIn(f.connection);
    await assert.rejects(prepared.embed(inputs, dimension, cancellation), error => error instanceof EmbeddingCallError && error.kind === 'Provider' && error.providerError?.kind === 'InvalidRequest');
  }
});
test('invalid_timeout_remains_a_configuration_failure_before_provider_execution', async () => {
  await using f = await fixture(); const prepared = await f.access.prepareIn(f.connection);
  assert.ok(Reflect.set(configuration(prepared), 'timeoutMs', -1n));
  const cancellation = new CancellationSignal(); cancellation.cancel(); await assert.rejects(prepared.embed(['input'], 1024n, cancellation), configurationError);
});
