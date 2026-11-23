import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SemanticVectorRow } from '@research-assistant/semantic-engine-api';
import { LanceDbStore } from './store.mts';

function row(id: string, vector: number[]): SemanticVectorRow {
  return { row_id: id, representation_id: `representation-${id}`, subject_kind: 'concept', subject_id: `concept-${id}`,
    subject_revision: 1n, representation_kind: 'concept_identity', language: 'en', input_sha256: 'a'.repeat(64),
    embedding_space_id: 'space-1', generation: 1n, vector, created_at: '2026-08-11T00:00:00.000Z' };
}
test('creates upserts searches reopens and deletes local table', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'semantic-engine-original-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const store = await LanceDbStore.open(directory, 'accepted_concepts', 3n);
  const first = await store.upsert(row('row-a', [1, 0, 0])), second = await store.upsert(row('row-b', [0, 1, 0]));
  assert.ok(second.dataset_version >= first.dataset_version); const update = await store.upsert(row('row-b', [0.9, 0.1, 0])); assert.equal(update.updated_rows, 1n);
  const hits = await store.search([1, 0, 0], 2n); assert.equal(hits.length, 2); assert.equal(hits[0]?.row_id, 'row-a');
  assert.ok(hits[0] && hits[1] && hits[0].distance <= hits[1].distance); assert.equal(await store.contains('row-a', 'a'.repeat(64)), true);
  store.close(); const reopened = await LanceDbStore.open(directory, 'accepted_concepts', 3n); t.after(() => reopened.close());
  assert.ok(await reopened.ensureReady() >= second.dataset_version); const deleted = await reopened.delete('row-a'); assert.ok(deleted > second.dataset_version);
  const remaining = await reopened.search([1, 0, 0], 2n); assert.equal(remaining.length, 1); assert.equal(remaining[0]?.row_id, 'row-b');
});
test('orders equal-distance hits by stable row identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'semantic-engine-original-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const store = await LanceDbStore.open(directory, 'accepted_concepts', 3n); t.after(() => store.close());
  // Insert in reverse identity order.  The query engine is free to return
  // equal-distance rows in either physical order; the Core adapter must make
  // the public result deterministic.
  await store.upsert(row('row-b', [1, 0, 0])); await store.upsert(row('row-a', [1, 0, 0]));
  assert.deepEqual((await store.search([1, 0, 0], 2n)).map(hit => hit.row_id), ['row-a', 'row-b']);
});
test('rejects wrong dimensions non finite values and namespace leaks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'semantic-engine-original-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const accepted = await LanceDbStore.open(directory, 'accepted_concepts', 3n); t.after(() => accepted.close());
  await assert.rejects(accepted.upsert(row('short', [1]))); await assert.rejects(accepted.upsert(row('nan', [NaN, 0, 0])));
  await accepted.upsert(row('accepted', [1, 0, 0])); const staging = await LanceDbStore.open(directory, 'candidate_staging', 3n); t.after(() => staging.close());
  assert.deepEqual(await staging.search([1, 0, 0], 2n), []);
});
test('rejects non-hex input hashes before they reach the Lance query', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'semantic-engine-original-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const store = await LanceDbStore.open(directory, 'accepted_concepts', 1n); t.after(() => store.close());
  const invalid = {...row('invalid-hash', [1]), input_sha256: 'g'.repeat(64)};
  await assert.rejects(store.upsert(invalid), cause => cause instanceof Error && 'kind' in cause && cause.kind === 'InvalidInput');
  await assert.rejects(store.contains('invalid-hash', 'g'.repeat(64)), cause => cause instanceof Error && 'kind' in cause && cause.kind === 'InvalidInput');
});
