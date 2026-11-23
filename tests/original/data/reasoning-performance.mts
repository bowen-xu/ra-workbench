/** All three original reasoning VM-growth/equivalence/migration rollback tests. */
import assert from'node:assert/strict';import{test}from'node:test';import{randomUUID}from'node:crypto';import sqlite3 from'@appthreat/sqlite3';
import{MIGRATIONS}from'../../../services/core/src/storage/migrations.mts';import{encodeCanonicalJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{register}from'../../../services/core/src/data-interface/operation-identity.mts';import{registerFunctions}from'../../../services/core/src/storage/schema-compat.mts';import{registerProjectionFunctions}from'../../../services/core/src/notes/projection-functions.mts';import{openNoteProjectionRuntime}from'../../../services/core/src/notes/catalog/node-runtime.mts';
import{sample,reportSample,sql208,append,edgePayloads,metadata,schema}from'./reasoning-performance-fixture.mts';
import{events,physical,history,journal,assertEvents,assertFk,applyMigration}from'./reasoning-fixture.mts';
function source(version:number):string{const value=MIGRATIONS.find(m=>m.version===version);assert.ok(value);return value.sql;}
test('summary_slice_lookup_vm_steps_scale_with_parts_and_deltas',async()=>{
 const medians:bigint[]=[];
 for(const count of[250,500,1000]){
  const steps:bigint[]=[];let shortened=false;
  for(let round=1;round<=3;round++){
   const identity={conversation:randomUUID(),turn:randomUUID(),item:randomUUID()},old=await sample(count,209,identity);reportSample(old,round);const optimized=await sample(count,210,identity);reportSample(optimized,round);
   assert.equal(old.engine,optimized.engine);assert.equal(old.bytes,optimized.bytes);assert.deepEqual(old.logical,optimized.logical);assert.deepEqual(old.physical,optimized.physical);assert.equal(old.slices,optimized.slices);assert.equal(old.metadata.length,optimized.metadata.length);
   const difference=old.metadata.findIndex((row,index)=>!Buffer.from(encodeCanonicalJsonValue(row)).equals(Buffer.from(encodeCanonicalJsonValue(optimized.metadata[index]))));assert.equal(difference,-1,`parts=${count}, round=${round}: first differing metadata row=${difference}`);
   assert.ok(old.steps>0n&&optimized.steps>0n);steps.push(optimized.steps);if(old.elapsedMs>10_000||optimized.elapsedMs>10_000){shortened=true;break;}
  }
  console.error(Buffer.from(encodeCanonicalJsonValue({kind:'reasoningSliceProfileSamples',parts:BigInt(count),roundsPerSchema:BigInt(steps.length),shortenedAfterSlowSample:shortened,equivalenceChecked:['logicalEvents','physicalSlices','partsMetadata']})).toString('utf8'));
  steps.sort((a,b)=>a<b?-1:a>b?1:0);medians.push(steps[Math.floor(steps.length/2)]);
 }
 for(let i=1;i<medians.length;i++)assert.ok(medians[i]<medians[i-1]*3n,`doubling parts/deltas exceeded linear/log-linear allowance: ${medians[i-1]} -> ${medians[i]} VM steps`);
});
test('indexed_lookup_matches_209_for_interleaving_replacement_unicode_and_empty_summaries',async()=>{
 const upgraded=await sql208(),id=randomUUID();await journal.createConversation(upgraded,id,'lookup equivalence');const expected=events(id,0n,edgePayloads(randomUUID()));await append(upgraded,id,expected);const before=await physical(upgraded,id);
 await applyMigration(upgraded,209,source(209));assertEvents(await history(upgraded,id),expected);assert.deepEqual(await physical(upgraded,id),before);const oldMetadata=await metadata(upgraded);assert.ok(oldMetadata);assert.equal(oldMetadata.length,4);
 // Same real SQLite database snapshot; the Node public backup binding is byte serialization/deserialization.
 const baseline=await sqlite3.deserializeFromBytes(await upgraded.serializeToBytes(),{resizable:true}),baselineProjection=await openNoteProjectionRuntime();register(baseline);registerFunctions(baseline);await registerProjectionFunctions(baseline,baselineProjection);await baseline.exec('pragma foreign_keys=on');
 await applyMigration(upgraded,210,source(210));assert.deepEqual(await metadata(upgraded),oldMetadata);assert.deepEqual(await physical(upgraded,id),before);
 const tail=events(id,BigInt(expected.length),edgePayloads(randomUUID()));await append(baseline,id,tail);await append(upgraded,id,tail);expected.push(...tail);
 assertEvents(await history(baseline,id),expected);assertEvents(await history(upgraded,id),expected);assert.deepEqual(await physical(baseline,id),await physical(upgraded,id));assert.deepEqual(await metadata(baseline),await metadata(upgraded));await assertFk(upgraded);baselineProjection.close();await baseline.close();await upgraded.close();
});
test('real_209_backfill_and_210_index_migrations_roll_back_without_changing_facts',async()=>{
 const sql=await sql208(),id=randomUUID();await journal.createConversation(sql,id,'migration rollback');const expected=events(id,0n,edgePayloads(randomUUID()));await append(sql,id,expected);const facts=await physical(sql,id);
 for(const version of[209,210]){
  await sql.exec(`create trigger fail_lookup_migration before insert on schema_migrations when new.version=${version} begin select raise(abort,'controlled lookup rollback'); end`);const oldSchema=await schema(sql),oldMetadata=await metadata(sql);
  await assert.rejects(applyMigration(sql,version,source(version)));assert.deepEqual(await schema(sql),oldSchema);assert.deepEqual(await metadata(sql),oldMetadata);assert.deepEqual(await physical(sql,id),facts);assertEvents(await history(sql,id),expected);await assertFk(sql);
  await sql.exec('drop trigger fail_lookup_migration');await applyMigration(sql,version,source(version));
 }
 assert.deepEqual(await physical(sql,id),facts);assert.equal((await metadata(sql))?.length,4);assertEvents(await history(sql,id),expected);await sql.close();
});
