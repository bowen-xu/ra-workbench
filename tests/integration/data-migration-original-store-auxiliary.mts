// Direct port: storage_environment.rs tests and storage_publication_proofs.rs inline tests.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {PublicationProofCache} from '../../services/core/src/storage/publication-proofs.mts';
import {validateDataEnvironment,validateDevelopmentDataDirectory,PRODUCTION_IDENTIFIER,DEVELOPMENT_IDENTIFIER} from '../../services/core/src/storage/environment.mts';
test('requires_matching_identifiers',()=>{
 validateDataEnvironment(DEVELOPMENT_IDENTIFIER,true,true);validateDataEnvironment(DEVELOPMENT_IDENTIFIER,false,true);validateDataEnvironment(PRODUCTION_IDENTIFIER,false,false);
 assert.throws(()=>validateDataEnvironment(PRODUCTION_IDENTIFIER,true,false));assert.throws(()=>validateDataEnvironment(PRODUCTION_IDENTIFIER,true,true));assert.throws(()=>validateDataEnvironment(DEVELOPMENT_IDENTIFIER,false,false));
});
test('development_data_override_requires_a_scoped_absolute_path',()=>{
 assert.equal(validateDevelopmentDataDirectory('/tmp/research-assistant-fixture'),'/tmp/research-assistant-fixture');for(const value of ['relative','/tmp/../private-data','/tmp','/'])assert.throws(()=>validateDevelopmentDataDirectory(value));
});
test('clones_share_proofs_but_separate_stores_start_cold',async()=>{
 const root=fileURLToPath(new URL('../../.tmp/stages-3/original-store-proofs/',import.meta.url));await mkdir(root,{recursive:true});const dir=await mkdtemp(path.join(root,'case-'));const firstSql=await sqlite3.open(':memory:');const store=await AppStore.forTest(firstSql,path.join(dir,'objects'));const copy=store.clone();
 store.recordBibliographyPublication('same-manuscript',Buffer.alloc(32,1));assert.ok(copy.bibliographyPublicationIsCurrent('same-manuscript',Buffer.alloc(32,1)));copy.invalidateBibliographyPublication('same-manuscript');assert.equal(store.bibliographyPublicationIsCurrent('same-manuscript',Buffer.alloc(32,1)),false);
 store.recordBibliographyPublication('same-manuscript',Buffer.alloc(32,2));const secondSql=await sqlite3.open(':memory:');const separate=await AppStore.forTest(secondSql,path.join(dir,'objects'));assert.equal(separate.bibliographyPublicationIsCurrent('same-manuscript',Buffer.alloc(32,2)),false);assert.ok(copy.bibliographyPublicationIsCurrent('same-manuscript',Buffer.alloc(32,2)));await firstSql.close();await secondSql.close();
});
test('proofs_are_bounded_and_replacing_one_preserves_other_entries',()=>{
 const cache=new PublicationProofCache();for(let id=0;id<64;id++)cache.record(String(id),Buffer.alloc(32,1));cache.record('0',Buffer.alloc(32,2));cache.record('64',Buffer.alloc(32,1));assert.ok(cache.contains('0',Buffer.alloc(32,2)));assert.equal(cache.contains('0',Buffer.alloc(32,1)),false);assert.equal(cache.contains('1',Buffer.alloc(32,1)),false);assert.ok(cache.contains('2',Buffer.alloc(32,1)));assert.ok(cache.contains('64',Buffer.alloc(32,1)));cache.invalidate('0');assert.equal(cache.contains('0',Buffer.alloc(32,2)),false);assert.ok(cache.contains('2',Buffer.alloc(32,1)));
});
test('poisoned_cache_never_proves_a_publication',()=>{
 const cache=new PublicationProofCache();cache.record('before',Buffer.alloc(32,1));const originalBoundary=cache as unknown as {mutate(operation:()=>void):void};assert.throws(()=>originalBoundary.mutate(()=>{throw new Error('synthetic interrupted cache mutation');}));assert.equal(cache.contains('before',Buffer.alloc(32,1)),false);cache.record('after',Buffer.alloc(32,2));assert.equal(cache.contains('after',Buffer.alloc(32,2)),false);
});
