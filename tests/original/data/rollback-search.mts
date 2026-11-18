/** Original append-only rollback visibility and historical fork assertions. */
import assert from'node:assert/strict';import{test}from'node:test';import{SqliteConversationCatalog}from'../../../services/core/src/agent/repository/catalog.mts';
import{rootDir}from'./reasoning-fixture.mts';import{ledger,uuid,open,authorize,append,preserved,assertPreserved,hidden,search,assertOnlyNew,assertHistory,history}from'./rollback-fixture.mts';
test('consecutive_user_rollbacks_hide_steers_compaction_and_summary_without_deleting_facts',async()=>{
 const root=await rootDir(),log=await ledger();let database=await open(root);await authorize(database,log.id);await append(database,log.events.slice(0,log.firstMarker),'immediate');const before=await database.withGuard(guard=>preserved(guard.raw,log.id));
 for(const term of['removed-steer-needle','removed-assistant-needle','removed-summary-needle','separate-public-part'])assert.equal((await search(database,term)).hits[0].turn_id,uuid(30));
 const commands=await append(database,log.events.slice(log.firstMarker,log.firstMarker+1),'automatic');assert.equal((await search(database,'removed-summary-needle')).hits.length,0);assert.equal((await search(database,'surviving-user-needle')).hits[0].turn_id,uuid(10));
 assert.deepEqual(await database.withGuard(guard=>hidden(guard.raw,log.id)),[uuid(30),uuid(40)]);await database.write(commands[0],{});assert.equal((await database.withGuard(guard=>hidden(guard.raw,log.id))).length,2);
 await append(database,log.events.slice(log.secondMarker),'automatic');await assertOnlyNew(database);await database.withGuard(async guard=>{assert.deepEqual(await hidden(guard.raw,log.id),[10,20,30,40].map(uuid));assertPreserved(before,await preserved(guard.raw,log.id));await assertHistory(guard.raw,log.id,log.events);});await database.shutdown();
 database=await open(root);await assertOnlyNew(database);await database.withGuard(guard=>assertHistory(guard.raw,log.id,log.events));await database.shutdown();
});
test('fork_through_new_turn_preserves_rollback_visibility_and_raw_parent_facts',async()=>{
 const root=await rootDir(),log=await ledger(),database=await open(root),command=await authorize(database,log.id);await append(database,log.events,'immediate');const catalog=new SqliteConversationCatalog(database),child=uuid(2),request={child_id:child,parent_id:log.id,through_turn_id:uuid(50),binding:structuredClone(command.binding)};
 const fork=await catalog.fork(request);assert.equal(fork.parent_end_seq,BigInt(log.events.length));assert.deepEqual(await catalog.fork(request),fork);
 for(const term of['removed-steer-needle','removed-assistant-needle','removed-summary-needle','surviving-user-needle'])assert.equal((await search(database,term)).hits.length,0,term);
 const fresh=await search(database,'new-user-needle');assert.equal(fresh.hits.length,2);assert.ok(fresh.hits.some(hit=>hit.conversation.id===child));
 await database.withGuard(async guard=>{assert.deepEqual(await hidden(guard.raw,child),await hidden(guard.raw,log.id));assert.equal((await history(guard.raw,child)).length,log.events.length);await assertHistory(guard.raw,log.id,log.events);});
 const earlier=uuid(3);await catalog.fork({child_id:earlier,parent_id:log.id,through_turn_id:uuid(30),binding:command.binding});assert.equal((await database.withGuard(guard=>hidden(guard.raw,earlier))).length,0);
 for(const term of['removed-assistant-needle','removed-summary-needle','surviving-user-needle']){const result=await search(database,term);assert.equal(result.hits.length,1,term);assert.equal(result.hits[0].conversation.id,earlier);}await database.shutdown();
});
