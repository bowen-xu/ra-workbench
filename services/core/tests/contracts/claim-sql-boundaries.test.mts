import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {readFile} from 'node:fs/promises';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ClaimDraft, EvidenceWriteInputV1} from '@research-assistant/workbench-backend-sdk/evidence-write';
import {RuntimePluginCatalog, type RuntimePluginPackage} from '../../src/runtime-plugins/index.mts';
import {ClaimsSql} from '../../src/runtime-plugins/literature-claims/resources.mts';
import {ClaimsError, execute} from '../../src/runtime-plugins/literature-claims/index.mts';
import {claimFrom, saveClaimIn} from '../../src/runtime-plugins/literature-claims/repository.mts';
import {query} from '../../src/runtime-plugins/literature-analysis/sqlite-rows.mts';

async function fixture(t: TestContext) {
  const db = await sqlite3.open(':memory:'); t.after(async () => {await db.close();});
  const catalog = new RuntimePluginCatalog(null), package_: RuntimePluginPackage = {packageKey: 'a'.repeat(64), manifest: {id: 'literature_library'}};
  t.mock.method(catalog, 'resource', async (key: string, relative: string) => {
    assert.equal(key, package_.packageKey);
    const bytes = relative === 'manifest.json' ? encodeJsonValue(package_.manifest) : await readFile(new URL('../../../../tests/fixtures/native-resources-v1/literature/'+relative.slice('data/'.length), import.meta.url));
    return {bytes, mimeType: 'text/plain'};
  });
  const sql = await ClaimsSql.load(catalog, package_);
  await db.exec(`create table research_projects(id text primary key,title text);
    create table claims(id text primary key,project_id text,statement text,origin text,provenance_kind text,epistemic_role text,revision integer,created_at text,updated_at text);
    create table research_object_revisions(id text,object_kind text,object_id text,revision integer,snapshot_json text,editor_kind text,change_reason text,created_at text);
    create table evidence_links(id text,claim_id text,anchor_id text,stance text,rationale text,created_at text,unique(claim_id,anchor_id,stance));
    create table source_anchors(id text,item_id text,attachment_id text,content_sha256 text,page_index integer,page_label text,rects_json text,quote_exact text,quote_prefix text,quote_suffix text,created_at text);
    create table bibliographic_items(id text,title text);create table attachments(id text,display_name text);
    create table reading_note_sources(current_anchor_id text,block_id text);create table note_blocks(id text,block_type text,status text,plain_text text);
    create table annotations(id text,anchor_id text,annotation_type text,body text);
    insert into bibliographic_items values('paper','Synthetic paper');insert into attachments values('attachment','Synthetic PDF');
    insert into source_anchors values('anchor','paper','attachment','synthetic-sha',0,null,'[]','Synthetic quote','','','synthetic-time');`);
  const decisions: EvidenceWriteInputV1[] = [], policy = {validate(input: EvidenceWriteInputV1) {decisions.push(input);}};
  const draft: ClaimDraft = {id: null, projectId: null, statement: '  Synthetic claim  ', epistemicRole: 'observation', expectedRevision: null, changeReason: null};
  return {db, sql, policy, decisions, draft};
}

test('fixed claim SQL preserves revisions, history and original link identity on repeated upsert', async t => {
  const {db, sql, policy, draft} = await fixture(t);
  const first = await execute(sql, policy, db, {kind: 'save', draft}); assert.equal(first.kind, 'claim'); if (first.kind !== 'claim') assert.fail();
  assert.equal(first.claim.statement, 'Synthetic claim'); assert.equal(first.claim.revision, 1n);
  const updated = await execute(sql, policy, db, {kind: 'save', draft: {...draft, id: first.claim.id, expectedRevision: 1n, statement: 'Changed'}});
  assert.equal(updated.kind, 'claim'); if (updated.kind !== 'claim') assert.fail(); assert.equal(updated.claim.revision, 2n);
  const request = {kind: 'link' as const, draft: {claimId: first.claim.id, anchorId: 'anchor', stance: 'supports', rationale: '  Original rationale  '}};
  const linked = await execute(sql, policy, db, request); assert.equal(linked.kind, 'link'); if (linked.kind !== 'link') assert.fail();
  const again = await execute(sql, policy, db, {...request, draft: {...request.draft, rationale: 'Changed rationale'}});
  assert.equal(again.kind, 'link'); if (again.kind !== 'link') assert.fail();
  assert.equal(again.link.id, linked.link.id); assert.equal(again.link.createdAt, linked.link.createdAt);
  assert.equal(again.link.rationale, 'Changed rationale'); assert.equal(again.link.source.quoteExact, 'Synthetic quote');
  assert.equal((await claimFrom(sql, db, first.claim.id)).evidenceCount, 1n);
  const history = await db.all('select revision from research_object_revisions order by revision'); assert.equal(history.length, 2);
  await assert.rejects(saveClaimIn(sql, policy, db, {...draft, id: first.claim.id, expectedRevision: 1n}, {value: null}), error => error instanceof ClaimsError && error.kind === 'RevisionConflict' && error.detail === 2n);
});

test('claim transaction rollback keeps driver cause private and preserves the original storage failure', async t => {
  const {db, sql, policy, draft} = await fixture(t);
  await db.exec("create trigger refuse_history before insert on research_object_revisions begin select raise(abort,'PRIVATE_SQL_TRIGGER');end");
  await assert.rejects(execute(sql, policy, db, {kind: 'save', draft}), error => {
    assert.ok(error instanceof ClaimsError); const native = error.native(); assert.equal(native.code, 'storage_error');
    assert.ok(!JSON.stringify(native.toJSON()).includes('PRIVATE_SQL_TRIGGER')); return true;
  });
  assert.equal((await db.all('select id from claims')).length, 0); assert.equal(db.inTransaction, false);
});

test('ordinal analysis reader validates driver row shape and finalizes after a refused row', async t => {
  const {db} = await fixture(t), rows = [];
  for await (const row of query(db, 'select ?1 union all select ?2', ['first', 'second'])) rows.push(row);
  assert.deepEqual(rows, [['first'], ['second']]);
  const statement = await db.prepare('select 1'), finalized = t.mock.method(statement, 'finalize');
  t.mock.method(statement, 'get', async () => ({unexpected: 'object-row'}));
  t.mock.method(db, 'prepare', async () => statement);
  await assert.rejects(async () => {for await (const _row of query(db, 'select 1', [])) assert.fail('invalid row accepted');});
  assert.equal(finalized.mock.callCount(), 1);
});

test('unexpected non-driver exceptions keep their identity at the claim read boundary', async t => {
  const {db, sql} = await fixture(t), sentinel = {kind: 'synthetic invariant'};
  t.mock.method(db, 'prepare', async () => {throw sentinel;});
  await assert.rejects(claimFrom(sql, db, 'claim'), error => error === sentinel);
});
