import {randomUUID} from 'node:crypto';
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NoteDocumentSerde} from '../../src/notes/model.mts';
import * as notes from '../../src/notes/hbs.mts';
import {commit} from '../../src/hbs-storage/index.mts';
import {fromJson} from '../original/serde-value.mts';
import {sqlInteger} from '../original/sqlite-values.mts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {Database, DatabaseGuard} from '../../src/data-interface/database.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {withDb, withDbGuard} from '../original/runtime-plugins/literature-trace/context-metadata-original/data.mts';

function object(value: JsonValue | undefined): Record<string, JsonValue> {
  assert.ok(value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, JsonValue>;
}

async function saveCoreNote(store: AppStore, page: string, operation: string) {
  return withDb(store, async db => {
    const document = fromJson(NoteDocumentSerde, {schemaVersion: 1n, pageId: page, blocks: [{id: 'guard-fixture-note', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: 'initial', styles: []}]}, children: []}]});
    const initial = object(await notes.seed(db, page, document)), saved = structuredClone(initial.saved!), blocks = object(saved).blocks; assert.ok(Array.isArray(blocks));
    const items = object(object(blocks[0]!).content!).items; assert.ok(Array.isArray(items)); object(items[0]!).text = 'Core note remains available';
    const result = object(await commit(store.generationPolicySource(), null, db, 'note', page, {id: operation, expectedVersion: sqlInteger(initial.version), saved, baseline: initial.baseline!})), snapshot = object(result.snapshot!);
    assert.deepEqual(snapshot.saved, saved); assert.deepEqual(snapshot.baseline, initial.baseline); return structuredClone(snapshot);
  });
}

test('original guarded fixture retains actual SQL/admission through await and releases after rejection', async () => {
  const directory=await mkdtemp(path.join(tmpdir(),'ra-original-guard-'));
  let database:Database|undefined;
  try {
    const sql=await openFixtureConnection(path.join(directory,'store.sqlite3'),async connection=>{if(database)await database.close();else await connection.close();});
    await migrate(sql);database=await Database.open(sql,path.join(directory,'data-log'));
    const store=await AppStore.forTestDatabase(database,path.join(directory,'objects'));
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),failure=new Error('synthetic guarded fixture rejection');
    const pending=withDbGuard(store,async guard=>{assert.ok(guard instanceof DatabaseGuard);assert.equal(guard.raw,sql);assert.ok(guard.fence());entered.resolve();await release.promise;throw failure;});
    const rejected=assert.rejects(pending,cause=>cause===failure);
    await entered.promise;
    let observed=false;
    const next=database.withGuard(async guard=>{observed=true;assert.deepEqual(await guard.raw.get('select 17 as value'),{value:17});});
    try {await setImmediate();assert.equal(observed,false);}finally{release.resolve();}
    await rejected;await next;assert.equal(observed,true);
    assert.equal(await withDbGuard(store,guard=>guard.raw.inTransaction),false);
    const note=await saveCoreNote(store,randomUUID(),randomUUID());assert.ok(Buffer.from(encodeJsonValue(note)).toString().includes('Core note remains available'));
  } finally {await database?.close();await rm(directory,{recursive:true,force:true});}
});
