import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fixture} from './nal-merge-import-fixture.mts';
import {Import, importIn} from '../../src/runtime-plugins/literature-nal-bootstrap/merge-import/index.mts';
import {BootstrapProblem} from '../../src/runtime-plugins/literature-nal-bootstrap/outcome.mts';
import {CaptureError} from '../../src/runtime-plugins/literature-nal-bootstrap/error.mts';
import {Row} from '../../src/runtime-plugins/literature-nal-bootstrap/rows.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {KnowledgeTermSerde, KnowledgeConceptSerde} from '@research-assistant/workbench-backend-sdk/knowledge-snapshot';
import {NalTermSerde} from '@research-assistant/workbench-backend-sdk/nal-state';
async function rejected(action: () => unknown | Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');}
function problem(value: unknown, phase: BootstrapProblem['phase']): BootstrapProblem {assert.ok(value instanceof BootstrapProblem); assert.equal(value.phase, phase); return value;}
async function count(f: Awaited<ReturnType<typeof fixture>>, table: string): Promise<bigint> {
  const row = await f.db.get('SELECT count(*) AS n FROM '+table); assert.ok(row); assert.ok(typeof row.n === 'bigint'); return row.n;
}

test('actual T1 concept creation persists trigger-provided readbacks, revisions and representation', async t => {
  const f = await fixture(t);
  await f.db.exec("CREATE TRIGGER term_actual AFTER INSERT ON terms BEGIN UPDATE terms SET text='trigger term',revision=9 WHERE id=new.id; END; CREATE TRIGGER concept_actual AFTER INSERT ON concepts BEGIN UPDATE concepts SET label='actual label',revision=7 WHERE id=new.id; END");
  const id = await f.io.createConcept('  Original Label  ', ' explanation '), actual = await f.merge.bootstrap.readConceptIn(f.db, id);
  assert.equal(actual.label, 'actual label'); assert.equal(actual.revision, 7n); assert.equal(actual.preferredTerm.text, 'trigger term');
  const snapshots = await f.db.all('SELECT object_kind,revision,snapshot_json FROM research_object_revisions ORDER BY rowid');
  assert.equal(snapshots.length, 2);
  const term = snapshots[0], concept = snapshots[1]; assert.ok(term && concept); assert.ok(typeof term.snapshot_json === 'string'); assert.ok(typeof concept.snapshot_json === 'string');
  assert.equal(KnowledgeTermSerde.decode(Buffer.from(term.snapshot_json)).revision, 9n);
  assert.deepEqual(KnowledgeConceptSerde.decode(Buffer.from(concept.snapshot_json)), actual);
  assert.equal(term.revision, 1n); assert.equal(concept.revision, 1n);
  assert.equal(await count(f, 'semantic_representations'), 1n); assert.equal(await count(f, 'embedding_outbox_jobs'), 0n);
  assert.equal(f.db.inTransaction, true);
});

test('configured semantic registration writes the original space, generation and idempotent queue', async t => {
  const f = await fixture(t); await f.db.exec("INSERT INTO ai_provider_settings VALUES('qwen-embedding',1,'synthetic-model','cn')");
  const id = await f.io.createConcept('Queue Concept', 'explanation'), actual = await f.merge.bootstrap.readConceptIn(f.db, id);
  assert.equal(await count(f, 'embedding_spaces'), 1n); assert.equal(await count(f, 'embedding_index_generations'), 1n);
  assert.equal(await count(f, 'embedding_records'), 1n); assert.equal(await count(f, 'embedding_outbox_jobs'), 1n);
  await f.io.semantic(actual);
  assert.equal(await count(f, 'semantic_representations'), 1n); assert.equal(await count(f, 'embedding_outbox_jobs'), 1n);
  await f.db.exec('UPDATE concepts SET revision=revision+1'); await f.io.semantic(await f.merge.bootstrap.readConceptIn(f.db, id));
  assert.equal(await count(f, 'semantic_representations'), 2n); assert.equal(await count(f, 'embedding_index_generations'), 1n);
  const jobs = await f.db.all('SELECT status,error_code FROM embedding_outbox_jobs ORDER BY rowid');
  assert.deepEqual(jobs.map(j=>j.status), ['canceled','queued']); assert.equal(jobs[0]?.error_code, 'superseded_representation');
  const records = await f.db.all('SELECT status FROM embedding_records ORDER BY rowid'); assert.deepEqual(records.map(r=>r.status), ['tombstoned','queued']);
});

test('legacy import freezes collections first, keeps same-name identities and converts relationships', async t => {
  const f = await fixture(t);
  await f.db.exec("INSERT INTO collections VALUES('a','Same','first',NULL),('b','Same','second',NULL); INSERT INTO collection_relation_types VALUES('sibling','相邻','反向',0); INSERT INTO collection_relations VALUES('relation','a','b','sibling'); INSERT INTO collection_memberships VALUES('paper','a'); INSERT INTO item_relation_assignments VALUES('paper','relation')");
  await f.io.legacy();
  const labels = await f.db.all("SELECT label FROM concepts WHERE label LIKE 'Same%' ORDER BY label");
  assert.deepEqual(labels.map(r=>r.label), ['Same','Same`旧归类-2']);
  assert.equal(await count(f, 'collections'), 2n); assert.equal(await count(f, 'nal_statements'), 4n);
  assert.equal((await f.db.get('SELECT legacy_imported,revision FROM nal_state'))?.legacy_imported, 1n);
  const before = await count(f, 'concepts'); await f.io.legacy(); assert.equal(await count(f, 'concepts'), before);
});

test('full import sequence on an empty legacy batch advances both flags in the caller transaction', async t => {
  const f = await fixture(t); await importIn(f.db, f.merge.bootstrap, f.merge.rules);
  assert.deepEqual(await f.db.get('SELECT legacy_imported,relation_semantics_version,revision FROM nal_state'), {legacy_imported: 1n, relation_semantics_version: 1n, revision: 2n});
  assert.equal(await count(f, 'concepts'), 0n); assert.equal(f.db.inTransaction, true);
});

test('repair wraps original legacy terms while preserving statement id and annotation links', async t => {
  const f = await fixture(t);
  await f.db.exec(`INSERT INTO concepts(id,label) VALUES('a','A'),('b','B'); INSERT INTO nal_statements VALUES('original','{"kind":"concept","id":"a"}','{"kind":"concept","id":"b"}','legacy'); INSERT INTO nal_annotations VALUES('annotation',NULL,'original','note');`);
  await f.io.repair(); const row = await f.db.get("SELECT id,subject,predicate FROM nal_statements WHERE id='original'");
  assert.ok(row); assert.ok(typeof row.subject === 'string'); assert.ok(typeof row.predicate === 'string');
  assert.deepEqual(NalTermSerde.decode(Buffer.from(row.subject)), {kind:'product',terms:[{kind:'concept',id:'a'},{kind:'concept',id:'b'}]});
  const predicate = NalTermSerde.decode(Buffer.from(row.predicate)); assert.equal(predicate.kind,'concept');
  assert.equal((await f.db.get("SELECT statement_id FROM nal_annotations WHERE id='annotation'"))?.statement_id,'original');
  assert.equal((await f.db.get('SELECT relation_semantics_version FROM nal_state'))?.relation_semantics_version,1n);
});

for (const referenced of [false,true]) test(`cleanup ${referenced ? 'preserves referenced' : 'deletes unused'} related-field placeholder`, async t => {
  const f = await fixture(t);
  await f.db.exec("INSERT INTO concepts(id,label,explanation) VALUES('placeholder','related-field','旧集合关系。反向显示：related-field；有向：false。'); INSERT INTO concept_search VALUES('placeholder')");
  if(referenced)await f.db.exec("INSERT INTO nal_annotations VALUES('annotation','placeholder',NULL,'note')");
  await f.io.cleanup(); const row = await f.db.get("SELECT deleted_at FROM concepts WHERE id='placeholder'");
  assert.ok(row); assert.equal(row.deleted_at===null,referenced); assert.equal(await count(f,'concept_search'),referenced?1n:0n);
});

for(const context of ['network','import','repair'] as const)test(`known row failure retains ${context} context, phase and actual Data error`,async t=>{
 const f=await fixture(t),io=new Import(f.db,f.merge.bootstrap,f.merge.rules,context);
 const error=problem(await rejected(()=>io.read('collections',f.sql('SELECT value FROM missing_fixture',['String']),[],'all',['String'])),'collections');
 assert.equal(error.context,context); assert.ok(error.cause.kind==='capture'); assert.ok(error.cause.diagnostic instanceof CaptureError);
 assert.ok(error.cause.diagnostic.diagnostic instanceof PluginDataError); assert.equal(error.cause.diagnostic.diagnostic.phase,'prepare');
});

for(const sentinel of [undefined,Symbol('original importer unwind')]){
 test(`term readback ${String(sentinel)} retains its identity and original preceding write`,async t=>{
  const f=await fixture(t);t.mock.method(f.merge.bootstrap,'readTermIn',async()=>{throw sentinel;});
  assert.equal(await rejected(()=>f.io.ensureTerm('term')),sentinel);assert.equal(await count(f,'terms'),1n);assert.equal(await count(f,'research_object_revisions'),0n);assert.equal(f.db.inTransaction,true);
 });
 test(`row decoder ${String(sentinel)} is not converted into a capture rejection`,async t=>{
  const f=await fixture(t);t.mock.method(Row.prototype,'text',()=>{throw sentinel;});
  assert.equal(await rejected(()=>f.io.ensureTerm('term')),sentinel);assert.equal(await count(f,'terms'),0n);
 });
 test(`unknown write grant ${String(sentinel)} is not wrapped as a Data cause`,async t=>{
  const f=await fixture(t);t.mock.method(f.merge.bootstrap.legacy_import_flag,'grant',()=>{throw sentinel;});
  assert.equal(await rejected(()=>f.io.write('importFlag',f.merge.bootstrap.legacy_import_flag,[])),sentinel);
 });
 test(`unknown revision getter ${String(sentinel)} is not rewritten as invalid structure`,async t=>{
  const f=await fixture(t),actual=await f.io.ensureTerm('term'),metadata=await f.io.policy('termInsert',f.merge.rules.legacyTermMetadata);
  Object.defineProperty(actual,'text',{get(){throw sentinel;}});
  assert.equal(await rejected(()=>f.io.revision('termRevision',actual.id,metadata,actual,KnowledgeTermSerde)),sentinel);
  assert.equal(await count(f,'research_object_revisions'),1n);
 });
 test(`unknown fact decoder ${String(sentinel)} propagates through actual complete load`,async t=>{
  const f=await fixture(t);await f.db.exec(`INSERT INTO nal_statements VALUES('fact','{"kind":"concept","id":"a"}','{"kind":"concept","id":"b"}','human')`);
  t.mock.method(NalTermSerde,'decode',()=>{throw sentinel;});assert.equal(await rejected(()=>f.io.complete('cleanupLoad')),sentinel);
 });
 test(`unknown semantic resource ${String(sentinel)} is not converted into a semantic failure`,async t=>{
  const f=await fixture(t),id=await f.io.createConcept('concept','description'),actual=await f.merge.bootstrap.readConceptIn(f.db,id);
  t.mock.method(f.merge.rules.legacyRenderConcept,'grant',()=>{throw sentinel;});
  assert.equal(await rejected(()=>f.io.semantic(actual)),sentinel);
 });
}

test('known malformed fact JSON remains the original cleanup-load structure rejection',async t=>{
 const f=await fixture(t);await f.db.exec("INSERT INTO nal_statements VALUES('fact','private malformed JSON','{}','human')");
 const error=problem(await rejected(()=>f.io.complete('cleanupLoad')),'cleanupLoad');assert.equal(error.cause.kind,'invalidStructure');
});

test('actual semantic SQL failure retains original stage and nested data diagnostic',async t=>{
 const f=await fixture(t),id=await f.io.createConcept('concept','description'),actual=await f.merge.bootstrap.readConceptIn(f.db,id);
 await f.db.exec('DROP TABLE semantic_representations');
 const error=problem(await rejected(()=>f.io.semantic(actual)),'representationLookup');assert.ok(error.cause.kind==='capture');
 assert.ok(error.cause.diagnostic.diagnostic instanceof PluginDataError);assert.equal(error.cause.diagnostic.diagnostic.phase,'prepare');
});
