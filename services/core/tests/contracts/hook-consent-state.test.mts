import test from 'node:test';
import assert from 'node:assert/strict';
import {SqliteHookConsent} from '../../src/agent/compaction-hook-config/consent.mts';
import {GrantKey,TrustError} from '../../src/agent/repository/compaction-hook-trust.mts';
import {Database} from '../../src/data-interface/database.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';

const root={canonicalPath:'/native/hooks',device:1n,inode:2n};
const revision='ab'.repeat(32);
async function fixture(){
 const owner=new SqliteHookConsent(Database.forCompatibilityFixture(await openFixtureConnection()));
 const sql=await owner.db.lock();
 try{await migrate(sql.raw);}finally{await sql.close();}
 const key=GrantKey.new(root.canonicalPath,'00000000-0000-0000-0000-000000000001','Notes',{providerId:'fixture',modelId:'model',revision:'v1'});
 await owner.update(key,0n,root,revision,true);
 return {owner,key,handle:await owner.load(key)};
}

test('poisoned live Hook state denies admission and cannot publish a reload',async()=>{
 const {owner,key,handle}=await fixture();
 assert.equal(handle.allows(key,root,revision),true);
 const guard=await handle.state.acquire();
 guard.poison();guard.release();
 assert.equal(handle.allows(key,root,revision),false);
 await assert.rejects(owner.read(key),cause=>cause instanceof TrustError&&cause.code==='Storage');
 assert.equal(handle.allows(key,root,revision),false);
 assert.equal(handle.ready,false);
 handle[Symbol.dispose]();
 await owner.db.shutdown();
});

test('Hook state publication waits outside SQL while admission stays closed',async()=>{
 const {owner,key,handle}=await fixture();
 const guard=await handle.state.acquire(),stored=Promise.withResolvers<void>();
 const publishing=owner.apply(key,async db=>{
  const row=await db.get('select 1');assert.ok(row);stored.resolve();
  return null;
 });
 await stored.promise;
 assert.equal(handle.allows(key,root,revision),false);
 // A blocked state publisher must already have released the database owner.
 const sql=await owner.db.lock();
 try{assert.ok(await sql.raw.get('select 1'));}finally{await sql.close();}
 guard.release();
 await publishing;
 assert.equal(handle.allows(key,root,revision),false);
 handle[Symbol.dispose]();
 await owner.db.shutdown();
});
