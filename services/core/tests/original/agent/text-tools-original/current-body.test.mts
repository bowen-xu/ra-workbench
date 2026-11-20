import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
/** All five original text_tools/tests.rs integration cases; real save/review/HBS owners. */
import {test} from 'node:test';import assert from 'node:assert/strict';
import {fixture,path,read,patch,decision,review,decisions,object,array,string,withDb} from './fixture.mts';
import * as hbs from '../../../../src/hbs-storage.mts';
import * as note from '../../../../src/agent/text-tools/note.mts';
import * as journal from '../../../../src/agent/text-tools/journal.mts';
test('current_body_saves_without_keeping_and_accept_undo_are_durable_and_idempotent',async t=>{
 const f=await fixture(t,true),target=path(f.page),before=object(await read(f,target)),first=patch(target,'old','new'),result=object(await f.tools.apply('call-1',first));
 assert.equal(object(array(result.targets)[0]).status,'applied');assert.deepEqual(await f.tools.apply('call-1',first),result);assert.ok(string(object(await read(f,target)).text).includes('new'));
 const saved=object(await f.tools.read({path:target,startChar:0n,maxChars:8000n,view:'saved'}));assert.notDeepEqual(saved.text,before.text);assert.ok(string(saved.text).includes('new'));assert.equal(must((await review(f)).pages[0]).before,before.text);
 await read(f,target);await f.tools.apply('call-2',patch(target,'new','newer'));const shown=await review(f),request=decision(f,shown,'accept'),requestId=request.requestId;
 const accepted=await decisions.decide(f.tools.store,request),repeated=await decisions.decide(f.tools.store,{...decision(f,shown,'accept'),requestId});assert.deepEqual(accepted,repeated);
 assert.equal(record(must(must(must(accepted.pages[0]).document.blocks[0]).props)).privateSidecar,'kept');assert.equal(object(array(object(must(must(accepted.pages[0]).document.blocks[0]).content).items)[0]).text,'newer');
 const savedReview=await withDb(f,db=>decisions.reviewSelected(db,f.tools.record.conversation_id,null,null));assert.ok(savedReview);assert.equal(savedReview.state,'accept');assert.equal(savedReview.generation,shown.generation);
 let snapshot=object(await withDb(f,db=>hbs.read(db,'note',f.page)));assert.deepEqual(snapshot.saved,snapshot.baseline);
 const undone=await decisions.decide(f.tools.store,decision(f,shown,'undo'));assert.equal(object(array(object(must(must(undone.pages[0]).document.blocks[0]).content).items)[0]).text,'old');
 snapshot=object(await withDb(f,db=>hbs.read(db,'note',f.page)));assert.deepEqual(snapshot.saved,snapshot.baseline,'whole Undo must settle the restored HBS baseline too');
});
test('patches_use_current_content_despite_old_read_revisions_and_enforce_access',async t=>{
 let f=await fixture(t,false),target=path(f.page);await read(f,target);let result=object(await f.tools.apply('readonly',patch(target,'old','new')));assert.equal(object(array(result.targets)[0]).status,'failed');assert.deepEqual(await withDb(f,db=>note.pending(db,f.tools.record.conversation_id)),[]);
 f=await fixture(t,true);target=path(f.page);await read(f,target);await withDb(f,db=>db.run('update note_pages set revision=revision+1 where id=?1',[f.page]));result=object(await f.tools.apply('stale',patch(target,'old','new')));assert.equal(object(array(result.targets)[0]).status,'applied');
 const mismatch=object(await f.tools.apply('mismatched-context',patch(target,'old','other')));assert.equal(object(array(mismatch.targets)[0]).status,'failed');await assert.rejects(f.tools.apply('invalid','*** Begin Patch\n*** Delete File: bad\nINVALID'));
});
test('creation_recycling_and_page_entrances_commit_as_one_group',async t=>{
 const f=await fixture(t,true),target=`notes/${f.parent}/new.md`,input=`*** Begin Patch\n*** Add File: ${target}\n+---\n+title: Child\n+---\n+\n+body\n*** End Patch`,result=object(await f.tools.apply('create',input));assert.equal(object(array(result.targets)[0]).status,'applied');
 const shown=await review(f);assert.equal(shown.pages.length,2);const created=shown.pages.find(page=>page.kind==='create');assert.ok(created);const id=created.pageId,accepted=await decisions.decide(f.tools.store,decision(f,shown,'accept'));
 assert.ok(accepted.pages.some(page=>page.pageId===id&&page.parentId===null));const parent=accepted.pages.find(page=>page.pageId===f.parent);assert.ok(parent);assert.ok(parent.document.blocks.some(block=>block.type==='researchObjectReference'&&record(must(block.props)).pageEntry===true&&object(block.content).targetId===id));
 const undone=await decisions.decide(f.tools.store,decision(f,shown,'undo'));assert.ok(undone.pages.some(page=>page.pageId===id&&page.status==='trashed'));
});
test('deleting_an_existing_note_is_reversible_without_resurrecting_unrelated_trash',async t=>{
 const f=await fixture(t,true),target=path(f.page);await read(f,target);const result=object(await f.tools.apply('delete',`*** Begin Patch\n*** Delete File: ${target}\n*** End Patch`));assert.equal(object(array(result.targets)[0]).status,'applied');const shown=await review(f),accepted=await decisions.decide(f.tools.store,decision(f,shown,'accept'));assert.equal(must(accepted.pages[0]).status,'trashed');const undone=await decisions.decide(f.tools.store,decision(f,shown,'undo'));assert.equal(must(undone.pages[0]).status,'active');
});
test('a_mixed_batch_reports_note_success_and_file_failure_and_does_not_replay_unknown_calls',async t=>{
 const f=await fixture(t,true),target=path(f.page);await read(f,target);const text=`*** Begin Patch\n*** Add File: workspace/unregistered/file.txt\n+text\n*** Update File: ${target}\n@@\n-old\n+new\n*** End Patch`,result=object(await f.tools.apply('mixed',text));assert.equal(result.status,'partial');assert.equal(object(array(result.targets)[0]).status,'failed');assert.equal(object(array(result.targets)[1]).status,'applied');assert.deepEqual(result,await f.tools.apply('mixed',text));
 await withDb(f,db=>journal.insertSql(db,f.tools.record.conversation_id,`${f.tools.record.request_id}:lost`,text));const lost=object(await f.tools.apply('lost',text));assert.ok(array(lost.targets).every(target=>object(target).status==='unknown'));await assert.rejects(f.tools.apply('mixed',text.replace('+new','+other')));
});
