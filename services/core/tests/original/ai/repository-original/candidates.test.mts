import {sqlInteger} from '../../sqlite-values.mts';
/** Original candidate persistence1/query2 bodies, including exact corruption fixtures. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getCandidate, listCandidates} from '../../../../src/ai/candidate-repository.mts';
import {database, insertSelectionSource, seed, save, selectionPayload, scalar, json} from './fixture.mts';
test('committed_candidate_does_not_depend_on_optional_view_assembly', async () => {
  const db = await database(); try {
    const [anchor] = await insertSelectionSource(db), [run, bundle] = await seed(db, anchor), content = json(selectionPayload('候选提交不能依赖可选摘要读取。'));
    await db.exec('drop table ai_candidate_summary_versions;'); const committed = await save(db, run.id, bundle, content);
    await assert.rejects(getCandidate(db, committed.id)); await assert.rejects(listCandidates(db, null, null));
    const repeated = await save(db, run.id, bundle, content); assert.equal(repeated.id, committed.id); assert.equal(repeated.payloadHash(), committed.payloadHash());
    assert.equal(sqlInteger(await scalar(db, 'select count(*) from ai_candidates where run_id = ?1', [run.id])), 1n);
    assert.equal(sqlInteger(await scalar(db, 'select count(*) from ai_candidate_revisions where candidate_id = ?1', [committed.id])), 1n);
  } finally {await db.close();}
});
test('paper_scope_filters_before_loading_other_papers_history', async () => {
  const db = await database(); try {
    const [anchor] = await insertSelectionSource(db), [run, bundle] = await seed(db, anchor), own = await save(db, run.id, bundle, json(selectionPayload('当前论文的候选。')));
    const [otherRun, otherBundle] = await seed(db, anchor), other = await save(db, otherRun.id, otherBundle, json(selectionPayload('其他论文的候选。')));
    await db.exec("insert into bibliographic_items\n        (id,item_type,title,created_at,updated_at)\n        values ('other-paper','journalArticle','Other Paper','now','now');");
    await db.run("update ai_evidence_items set paper_id='other-paper' where bundle_id=?1", [otherBundle.id]); await db.exec('pragma ignore_check_constraints=on;');
    await db.run("insert into ai_candidate_revisions\n             (id,candidate_id,revision,payload_json,payload_hash,editor_kind,source_run_id,parent_revision,change_reason,created_at)\n             select 'unreadable-foreign-history',candidate_id,2,'invalid json',payload_hash,'human',null,1,'fixture','now'\n             from ai_candidate_revisions where candidate_id=?1 and revision=1", [other.id]);
    await db.exec('pragma ignore_check_constraints=off;'); await assert.rejects(listCandidates(db, null, null));
    const scoped = await listCandidates(db, null, 'paper-ai'); assert.equal(scoped.length, 1); assert.equal(scoped[0]?.id, own.id); assert.ok(scoped[0].revisions.length > 0);
    assert.equal((await listCandidates(db, 'project-ai', 'paper-ai')).length, 1); assert.deepEqual(await listCandidates(db, 'missing-project', 'paper-ai'), []);
    assert.deepEqual(await listCandidates(db, null, 'missing-paper'), []);
    await db.run("update ai_evidence_items set paper_id='other-paper' where bundle_id=?1 and ordinal=1", [bundle.id]); assert.deepEqual(await listCandidates(db, null, 'paper-ai'), []);
  } finally {await db.close();}
});
test('list_candidates_skips_unloadable_candidates', async () => {
  const db = await database(); try {
    const [anchor] = await insertSelectionSource(db), [run, bundle] = await seed(db, anchor), valid = await save(db, run.id, bundle, json(selectionPayload('可读取的候选。')));
    await db.exec("pragma foreign_keys = off;\n             insert into ai_runs\n             (id, task_kind, status, provider_id, model_id, reasoning_effort,\n              pipeline_version, prompt_version, output_schema_version, user_goal,\n              scope_hash, input_item_count, max_input_tokens, max_output_tokens,\n              timeout_ms, cancel_requested, created_at, updated_at)\n             values ('bad-run', 'selection_explanation', 'needs_review',\n                     'fixture-generation', 'fixture-model', null,\n                     'selection-runtime-v1', 'selection-quote-first-v1', 1, '',\n                     'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',\n                     1, 1000, 500, 5000, 0, 'later', 'later');\n             insert into ai_evidence_items\n             (id, bundle_id, citation_key, ordinal, anchor_id, paper_id, paper_title,\n              attachment_id, content_sha256, page_index, page_label, quote_exact,\n              quote_prefix, quote_suffix, context_text, relation_kind, validation_status,\n              created_at)\n             values ('bad-evidence', 'missing-bundle', 'BAD-1', 0, 'missing-anchor',\n                     'paper-ai', 'Grounded Paper', 'attachment-ai',\n                     'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',\n                     0, null, 'quote', '', '', 'quote', 'direct_quote', 'valid', 'later');\n             insert into ai_candidates\n             (id, run_id, evidence_bundle_id, candidate_kind, schema_version,\n              current_revision, review_state, validation_status, original_payload_hash,\n              created_at, updated_at)\n             values ('bad-candidate', 'bad-run', 'missing-bundle',\n                     'selection_explanation_v1', 1, 1, 'unreviewed', 'valid',\n                     'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',\n                     'later', 'later');\n             insert into ai_candidate_revisions\n             (id, candidate_id, revision, payload_json, payload_hash, editor_kind,\n              source_run_id, parent_revision, change_reason, created_at)\n             values ('bad-revision', 'bad-candidate', 1, '{}',\n                     'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',\n                     'ai', 'bad-run', null, 'provider_generation', 'later');\n             pragma foreign_keys = on;");
    await assert.rejects(getCandidate(db, 'bad-candidate')); const listed = await listCandidates(db, null, null); assert.equal(listed.length, 1); assert.equal(listed[0]?.id, valid.id);
  } finally {await db.close();}
});
