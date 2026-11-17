// All 19 original top-level core/storage_migration_tests.rs tests, c54f796.
// Source transfer only. Directory child tests remain with their separate owner.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {database, migration, sql, values, scalar, tuple, transaction, formatted, seedV26AiGraph, readerGraphSnapshot} from './data-migration-original-storage-chain-fixture.mts';
test('expanded_literature_types_preserve_existing_relationships', async context => {
  const db = await database(context, 42), q = (index: number) => sql('expanded_literature_types_preserve_existing_relationships', index); await db.exec(q(0)); await db.exec(q(1)); await transaction(db, async tx => {await tx.exec(migration(43));}); await db.exec(q(2));
  await tuple(db, q(3), [1n, 1n]); assert.equal((await db.all(q(4))).length, 0);
  const kinds = ['magazineArticle', 'newspaperArticle', 'book', 'bookSection', 'manuscript', 'thesis', 'dataset', 'computerProgram', 'webpage', 'standard', 'patent']; for (const [index, kind] of kinds.entries()) await db.run(q(5), [`supported-type-${index}`, kind]); await assert.rejects(db.run(q(6), []));
});
test('conference_metadata_migration_preserves_items_and_adds_empty_fields', async context => {
  const db = await database(context, 43), q = (index: number) => sql('conference_metadata_migration_preserves_items_and_adds_empty_fields', index); await db.run(q(0), []); await db.exec(migration(44)); await tuple(db, q(1), ['Existing container', '', '', '']);
});
test('paper_suggestion_runtime_migration_preserves_the_complete_ai_graph', async context => {
  const db = await database(context, 26), q = (index: number) => sql('paper_suggestion_runtime_migration_preserves_the_complete_ai_graph', index); await seedV26AiGraph(db); await db.exec(migration(27));
  for (const table of ['ai_scope_items', 'ai_run_stages', 'ai_evidence_bundles', 'ai_evidence_items', 'ai_candidates', 'ai_candidate_revisions', 'ai_review_decisions', 'ai_evidence_inspections', 'ai_overview_retry_runs', 'ai_overview_profile_runs', 'ai_attention_feedback']) await tuple(db, formatted(q(0), {table}), [1n]);
  assert.equal((await db.all(q(1))).length, 0); await db.run(q(2), ['d'.repeat(64)]); await db.run(q(3), []);
});
test('research_candidate_migration_preserves_the_complete_ai_graph', async context => {
  const db = await database(context, 31), q = (index: number) => sql('research_candidate_migration_preserves_the_complete_ai_graph', index); await seedV26AiGraph(db); await db.exec(q(0)); await db.exec(migration(32));
  for (const table of ['ai_scope_items', 'ai_run_stages', 'ai_evidence_bundles', 'ai_evidence_items', 'ai_candidates', 'ai_candidate_revisions', 'ai_review_decisions', 'ai_evidence_inspections', 'ai_overview_retry_runs', 'ai_overview_profile_runs', 'ai_attention_feedback', 'ai_suggestion_run_contexts', 'ai_suggestion_item_decisions']) await tuple(db, formatted(q(1), {table}), [1n]);
  assert.equal((await db.all(q(2))).length, 0); await db.run(q(3), ['e'.repeat(64)]);
});
test('attachment_reading_state_migration_preserves_state_and_allows_each_attachment', async context => {
  const db = await database(context, 35), q = (index: number) => sql('attachment_reading_state_migration_preserves_state_and_allows_each_attachment', index); await db.exec(q(0)); await db.exec(migration(36)); await db.run(q(1), []); await tuple(db, q(2), [2n, 12n]);
});
test('reader_view_state_v2_migration_accepts_v2_and_preserves_legacy_rows', async context => {
  const db = await database(context, 36), q = (index: number) => sql('reader_view_state_v2_migration_accepts_v2_and_preserves_legacy_rows', index); await db.exec(q(0)); await db.exec(migration(37)); assert.equal(await scalar(db, q(1)), null);
  const viewState = '{"schemaVersion":2,"pageIndex":7,"scale":{"kind":"page-width"},"top":511,"left":13,"scrollMode":"vertical","spreadMode":"none"}'; await db.run(q(2), [viewState]); await assert.rejects(db.run(q(3), []));
});
test('reader_v2_migrations_preserve_v1_graph_and_round_trip_v2_payloads', async context => {
  const db = await database(context, 37), q = (index: number) => sql('reader_v2_migrations_preserve_v1_graph_and_round_trip_v2_payloads', index), sha256 = 'f'.repeat(64); await db.exec(formatted(q(0), {sha256})); const before = await readerGraphSnapshot(db);
  for (const version of [38, 39]) await transaction(db, async tx => {await tx.exec(migration(version)); await tx.run(q(1), [BigInt(version)]);});
  assert.deepEqual(await readerGraphSnapshot(db), before); await tuple(db, q(2), [1n, 1n, 1n, 1n]); await tuple(db, q(3), [1n, 1n, null, null, null]);
  const viewState = '{"schemaVersion":2,"pageIndex":8,"scale":{"kind":"numeric","value":1.375},"top":240,"left":12,"scrollMode":"vertical","spreadMode":"none"}', selector = `{"schemaVersion":2,"attachmentSha256":"${sha256}","anchorId":"anchor-reader-v1","segments":[{"pageIndex":8,"pageLabel":"ix","rects":[{"x":1,"y":2,"width":3,"height":4}],"exactText":"stable quote","prefix":"before ","suffix":" after"}]}`;
  await db.run(q(4), [viewState]); await db.run(q(5), [selector]); await db.run(q(6), [selector]); await tuple(db, q(7), [viewState, selector, selector]); assert.equal((await db.all(q(8))).length, 0);
});
test('paper_ai_model_usage_migration_preserves_turns_and_accepts_model_snapshots', async context => {
  const db = await database(context, 50), q = (index: number) => sql('paper_ai_model_usage_migration_preserves_turns_and_accepts_model_snapshots', index); await db.exec(q(0)); await db.exec(migration(51)); await tuple(db, q(1), ['qwen-vl', 'Answer', null, 128n, null]); await db.run(q(2), []); await db.run(q(3), []); await tuple(db, q(4), ['high', 'high', 32768n, 'models_dev']);
});
test('paper_ai_turn_cancellation_migration_preserves_snapshots_and_accepts_canceled_status', async context => {
  const db = await database(context, 51), q = (index: number) => sql('paper_ai_turn_cancellation_migration_preserves_snapshots_and_accepts_canceled_status', index); await db.exec(q(0)); await db.exec(q(1));
  await transaction(db, async tx => {await tx.exec(migration(52)); assert.equal((await tx.all(q(2))).length, 0);}); await db.exec(q(3)); assert.equal(await scalar(db, q(4)), 'paper_ai_reading_turns');
  await db.run(q(5), []); await tuple(db, q(6), ['canceled', 'Partial answer', '{"messages":[]}', 'high', 32768n]); await assert.rejects(db.run(q(7), []));
});
test('paper_ai_turn_messages_migration_preserves_legacy_conversation_order', async context => {
  const db = await database(context, 52), q = (index: number) => sql('paper_ai_turn_messages_migration_preserves_legacy_conversation_order', index); await db.exec(q(0)); await db.exec(migration(53)); const answered = await scalar(db, q(1)), pending = await scalar(db, q(2)); assert.equal(typeof answered, 'string'); assert.equal(typeof pending, 'string');
  assert.deepEqual(JSON.parse(answered as string), [{id: 'turn-with-answer-user-0', role: 'user', content: 'Question'}, {id: 'turn-with-answer-assistant-0', role: 'assistant', content: 'Answer'}]); assert.deepEqual(JSON.parse(pending as string), [{id: 'turn-without-answer-user-0', role: 'user', content: 'Pending'}]);
});
test('docling_daemon_settings_migration_requires_conda_and_removes_legacy_command', async context => {
  const db = await database(context, 53), q = (index: number) => sql('docling_daemon_settings_migration_requires_conda_and_removes_legacy_command', index); await db.run(q(0), []); await db.exec(migration(54)); await tuple(db, q(1), ['research', 600000n, 120000n]); await tuple(db, q(2), [0n]);
});
test('semantic_vector_control_plane_enforces_spaces_generations_and_ready_state', async context => {
  const db = await database(context, 55), q = (index: number) => sql('semantic_vector_control_plane_enforces_spaces_generations_and_ready_state', index);
  await db.run(q(0), ['space-1', 'qwen', 'cn-beijing', 'text-embedding-v4', '2026-08', 1024n]); await db.run(q(1), ['representation-1', 'concept-1', 'preferred label: X\nsemantic identity: a test identity', 'a'.repeat(64)]); await assert.rejects(db.run(q(2), ['generation-invalid'])); await db.run(q(3), ['generation-1']); await assert.rejects(db.run(q(4), ['generation-2'])); await assert.rejects(db.run(q(5), ['record-invalid'])); await db.run(q(6), ['record-1']); await assert.rejects(db.run(q(7), ['representation-1'])); await assert.rejects(db.run(q(8), ['generation-path-invalid']));
});
test('semantic_generation_identity_allows_parallel_rebuilds_and_same_text_concepts', async context => {
  const db = await database(context, 55), q = (index: number) => sql('semantic_generation_identity_allows_parallel_rebuilds_and_same_text_concepts', index); await db.exec(q(0)); await db.exec(q(1)); await db.exec(migration(56)); await db.exec(q(2)); await db.run(q(3), ['a'.repeat(64)]); await db.exec(q(4)); await tuple(db, q(5), [1n]); assert.equal((await db.all(q(6))).length, 0);
});
test('paper_analysis_migration_preserves_ai_candidates_and_enables_concept_runs', async context => {
  const db = await database(context, 57), q = (index: number) => sql('paper_analysis_migration_preserves_ai_candidates_and_enables_concept_runs', index); await db.exec(q(0)); await db.exec(q(1)); await db.exec(migration(58)); await db.exec(q(2)); assert.equal(await scalar(db, q(3)), 'paper_overview_unit_v1'); await db.run(q(4), ['c'.repeat(64)]); assert.equal((await db.all(q(5))).length, 0);
});
test('paper_concept_acceptance_migration_preserves_relations_and_adds_graph_predicates', async context => {
  const db = await database(context, 58), q = (index: number) => sql('paper_concept_acceptance_migration_preserves_relations_and_adds_graph_predicates', index); await db.exec(q(0)); await db.exec(q(1)); await db.exec(migration(59)); await db.exec(q(2)); assert.equal(await scalar(db, q(3)), 'related_to'); await db.run(q(4), []); assert.equal((await db.all(q(5))).length, 0);
});
test('paper_reading_bootstrap_migration_marks_legacy_sessions_fresh_and_immutable', async context => {
  const db = await database(context, 59), q = (index: number) => sql('paper_reading_bootstrap_migration_marks_legacy_sessions_fresh_and_immutable', index); await db.exec(q(0)); const providerId = await scalar(db, q(1)); assert.equal(typeof providerId, 'string'); await db.run(q(2), [providerId]); await db.exec(migration(60)); await tuple(db, q(3), ['fresh_paper', '[]', null]); await assert.rejects(db.run(q(4), []), 'bootstrap identity is immutable after session creation');
});
test('concept_retrieval_migration_indexes_current_concepts_and_constrains_traces', async context => {
  const db = await database(context, 60), q = (index: number) => sql('concept_retrieval_migration_indexes_current_concepts_and_constrains_traces', index); await db.exec(q(0)); await db.exec(migration(61)); assert.equal(await scalar(db, q(1)), 'retrieval-concept'); await db.run(q(2), []); assert.equal(await scalar(db, q(3)), 'retrieval-concept'); await db.run(q(4), ['a'.repeat(64)]); await assert.rejects(db.run(q(5), []), 'sent traces require a sent timestamp');
});
test('concept_algorithm_migration_keeps_derived_runs_separate_from_formal_relations', async context => {
  const db = await database(context, 61), q = (index: number) => sql('concept_algorithm_migration_keeps_derived_runs_separate_from_formal_relations', index); await db.exec(migration(62)); await db.run(q(0), ['a'.repeat(64)]); await assert.rejects(db.run(q(1), ['b'.repeat(64)]), 'community detection is not an accepted algorithm kind'); await tuple(db, q(2), [0n]);
});
test('agent_legacy_migrations_are_registered_as_one_upgrade_chain', async context => {
  const db = await database(context, 108), q = (index: number) => sql('agent_legacy_migrations_are_registered_as_one_upgrade_chain', index);
  assert.deepEqual((await db.all(q(0))).map(row => BigInt(Object.values(row)[0] as number | bigint)), [105n, 106n, 107n, 108n]); const columns = (await db.all(q(1))).map(row => Object.values(row)[1]); assert.ok(columns.includes('terminal_status')); assert.ok(columns.includes('candidate_id')); const a = await scalar(db, q(2)), b = await scalar(db, q(3)); assert.equal(BigInt(a as number | bigint), 1n); assert.equal(BigInt(b as number | bigint), 1n);
});
