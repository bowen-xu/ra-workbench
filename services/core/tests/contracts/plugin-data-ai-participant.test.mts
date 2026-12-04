/** Core's `core.ai` participant: indexing a subject without a configured
 * embedding space, and retiring a subject in the caller's transaction — its
 * queued or running jobs are canceled and its live records tombstoned with
 * the caller's reason, other subjects stay untouched, and a failed plugin
 * operation rolls the retirement back. Synthetic rows; no model is called. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {code, fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

const AI_BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
await serveBackend({
  async index_subject({payload, callParticipant}) {return callParticipant('core.ai', 'indexRepresentation', payload);},
  async space({callParticipant}) {return callParticipant('core.ai', 'embeddingSpace', {});},
  async retire_subject({payload, callParticipant}) {return callParticipant('core.ai', 'retireSubject', payload);},
  async retire_then_fail({payload, callParticipant}) {
    await callParticipant('core.ai', 'retireSubject', payload);
    throw new BackendFailure('sample_forced_rollback', 'abort after retirement');
  },
  async retire_in_read({callParticipant}) {return callParticipant('core.ai', 'retireSubject', {subjectKind: 'source_anchor', subjectId: 'read-only', errorCode: 'not_allowed'});},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;
const OPERATIONS = [['index_subject', 'write'], ['space', 'read'], ['retire_subject', 'write'], ['retire_then_fail', 'write'], ['retire_in_read', 'read']] as const;
const AT = '2026-12-04T00:00:00.000Z';
/** One representation, one embedding record and one job per subject. */
const seedSubject = (subject: string, job: 'queued' | 'running') => [
  `insert into semantic_representations (id, subject_kind, subject_id, subject_revision, representation_kind, namespace, language, render_version, rendered_text, input_sha256, created_at) values ('rep-${subject}', 'source_anchor', '${subject}', 1, 'source_passage', 'source_passages', 'en', 'source-passage-v1', 'text of ${subject}', '${subject.padEnd(64, '0')}', '${AT}');`,
  `insert into embedding_records (id, representation_id, embedding_space_id, index_generation_id, lance_table, lance_row_id, vector_encoding, status, created_at, updated_at) values ('rec-${subject}', 'rep-${subject}', 'space-1', 'gen-1', 'source_passages', 'row-${subject}', 'float32', 'queued', '${AT}', '${AT}');`,
  job === 'queued'
    ? `insert into embedding_outbox_jobs (id, embedding_record_id, attempt, status, idempotency_key, created_at) values ('job-${subject}', 'rec-${subject}', 1, 'queued', 'embedding:rec-${subject}:1', '${AT}');`
    : `insert into embedding_outbox_jobs (id, embedding_record_id, attempt, status, idempotency_key, lease_owner, lease_expires_at, created_at, started_at) values ('job-${subject}', 'rec-${subject}', 1, 'running', 'embedding:rec-${subject}:1', 'worker-1', '2999-01-01T00:00:00.000Z', '${AT}', '${AT}');`,
];

test('core.ai indexes without a configured space and retires a subject atomically inside the plugin transaction', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-ai'), 'sample-ai', [], {participants: ['core.ai'], backend: AI_BACKEND, statements: {}, operations: OPERATIONS});
  await writePackage(join(f.packages, 'sample-no-ai'), 'sample-no-ai', [], {backend: AI_BACKEND, statements: {}, operations: OPERATIONS});

  const app = await start(t, f, 15_000);
  await app.core("insert into embedding_spaces (id, provider_id, region, model_id, model_revision, dimension, scalar_type, distance_metric, normalization, document_input_role, query_input_role, instruction_set_version, created_at) values ('space-1', 'qwen-embedding', '', 'model', 'model', 1024, 'float32', 'cosine', 'l2', 'document', 'query', 'v1', '2026-12-04T00:00:00.000Z');");
  await app.core("insert into embedding_index_generations (id, namespace, embedding_space_id, backend_kind, generation, status, relative_database_path, lance_table, index_kind, config_json, created_at, activated_at) values ('gen-1', 'source_passages', 'space-1', 'lancedb', 1, 'active', 'space-1/generation-000001', 'source_passages', 'exact', '{}', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');");
  for (const sql of [...seedSubject('survivor', 'queued'), ...seedSubject('merged', 'queued'), ...seedSubject('leased', 'running')]) await app.core(sql);

  // 1. Without a configured embedding space, indexing stores the representation only.
  assert.deepEqual(json(await app.run('space', {}, undefined, 'sample-ai')), null);
  const indexed = json(await app.run('index_subject', {
    subjectKind: 'source_anchor', subjectId: 'fresh', subjectRevision: 1, representationKind: 'source_passage', namespace: 'source_passages',
    language: 'en', renderVersion: 'source-passage-v1', renderedText: 'fresh text', inputSha256: 'f'.repeat(64), instructionSetVersion: 'source-passage-v1', dimension: 1024,
  }, 'req-index-1', 'sample-ai'));
  assert.equal(indexed.queued, false);
  assert.equal(await app.store.query(db => db.get("select count(*) as c from semantic_representations where subject_id = 'fresh'").then(row => Number(row?.c))), 1);

  // 2. A package that does not declare the participant cannot retire, and a read operation cannot either.
  await assert.rejects(() => app.run('retire_subject', {subjectKind: 'source_anchor', subjectId: 'merged', errorCode: 'subject_merged'}, 'req-denied', 'sample-no-ai'), code('plugin_participant_denied'));
  await assert.rejects(() => app.run('retire_in_read', {}, undefined, 'sample-ai'), code('plugin_participant_read_only'));

  // 3. Validation precedes any change.
  for (const [index, payload] of [
    {subjectId: 'merged', errorCode: 'subject_merged'},
    {subjectKind: 'source_anchor', subjectId: 'merged'},
    {subjectKind: 'source_anchor', subjectId: ' ', errorCode: 'subject_merged'},
    {subjectKind: 'source_anchor', subjectId: 'merged', errorCode: 'Concept Merged'},
    {subjectKind: 'source_anchor', subjectId: 'merged', errorCode: 'x'.repeat(121)},
  ].entries()) {
    await assert.rejects(() => app.run('retire_subject', payload, `req-invalid-${index}`, 'sample-ai'), code('invalid_input'));
  }
  const state = () => app.store.query(async db => ({
    jobs: (await db.all<{id: string; status: string; error_code: string | null; lease_owner: string | null; finished_at: string | null}>('select id, status, error_code, lease_owner, finished_at from embedding_outbox_jobs order by id')),
    records: (await db.all<{id: string; status: string; error_code: string | null; stale_at: string | null}>('select id, status, error_code, stale_at from embedding_records order by id')),
  }));
  const before = await state();
  assert.deepEqual(before.jobs.map(job => [job.id, job.status]), [['job-leased', 'running'], ['job-merged', 'queued'], ['job-survivor', 'queued']]);

  // 4. A plugin failure after the retirement leaves every row as it was.
  await assert.rejects(() => app.run('retire_then_fail', {subjectKind: 'source_anchor', subjectId: 'merged', errorCode: 'subject_merged'}, 'req-rollback', 'sample-ai'),
    code('sample_forced_rollback', 'rolledBack'));
  assert.deepEqual(await state(), before);

  // 5. Retiring one subject cancels its job and tombstones its record with the reason; the others are untouched.
  const retired = json(await app.run('retire_subject', {subjectKind: 'source_anchor', subjectId: 'merged', errorCode: 'subject_merged'}, 'req-retire-1', 'sample-ai'));
  assert.deepEqual(retired, {canceled: 1, tombstoned: 1});
  const after = await state();
  assert.deepEqual(after.jobs.map(job => [job.id, job.status, job.error_code, job.lease_owner, job.finished_at !== null]),
    [['job-leased', 'running', null, 'worker-1', false], ['job-merged', 'canceled', 'subject_merged', null, true], ['job-survivor', 'queued', null, null, false]]);
  assert.deepEqual(after.records.map(record => [record.id, record.status, record.error_code, record.stale_at !== null]),
    [['rec-leased', 'queued', null, false], ['rec-merged', 'tombstoned', 'subject_merged', true], ['rec-survivor', 'queued', null, false]]);
  // Retiring again changes nothing; a running job is canceled and its lease released.
  assert.deepEqual(json(await app.run('retire_subject', {subjectKind: 'source_anchor', subjectId: 'merged', errorCode: 'subject_merged'}, 'req-retire-2', 'sample-ai')), {canceled: 0, tombstoned: 0});
  assert.deepEqual(json(await app.run('retire_subject', {subjectKind: 'source_anchor', subjectId: 'leased', errorCode: 'subject_merged'}, 'req-retire-3', 'sample-ai')), {canceled: 1, tombstoned: 1});
  const leased = (await state()).jobs.find(job => job.id === 'job-leased');
  assert.deepEqual([leased?.status, leased?.lease_owner], ['canceled', null]);
  // A subject kind that has no representation is a no-op rather than an error.
  assert.deepEqual(json(await app.run('retire_subject', {subjectKind: 'context_item', subjectId: 'merged', errorCode: 'subject_merged'}, 'req-retire-4', 'sample-ai')), {canceled: 0, tombstoned: 0});
});
