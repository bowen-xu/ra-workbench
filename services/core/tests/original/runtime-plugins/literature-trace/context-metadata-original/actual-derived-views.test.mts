import {requiredValue as requireFixtureValue} from "../../../serde-value.mts";
import {originalSql} from "../../../sqlite-hooks.mts";
import {copyDto} from '../../../serde-value.mts';
/** Original derived_views.rs full five ignored cases. */
import {test} from 'node:test';import assert from 'node:assert/strict';
import {DerivedResearchViewDraftSerde} from '@research-assistant/workbench-backend-sdk/derived-view';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NativeHostError} from '../../../../../src/runtime-plugins/native/diagnostics.mts';
import {setup,save,list,counts} from './actual-derived-view-fixture.mts';
import {withDb,rowValues,close,requiresPackage,reopenActualFixture,parseUuid,must} from './actual-matrix-fixture.mts';
async function rejected<T>(operation:Promise<T>){try{await operation;}catch(error){assert.ok(error instanceof NativeHostError);return error;}assert.fail('expected original Native failure');}
test('actual_package_derived_views_create_update_preserve_history_and_reopen',requiresPackage,async t=>{
  let[f,draft]=await setup(t);assert.deepEqual(await list(f),[]);const created=await save(f,structuredClone(draft));assert.equal(created.title,'Comparison Ω');assert.equal(created.scopeNote,'Two selected cells');assert.equal(created.provenanceKind,'human_original');assert.equal(created.providerId,null);assert.deepEqual(created.inputs,draft.inputs);assert.deepEqual(created.items,draft.items);
  const snapshot=await withDb(f.store,db=>rowValues(db,'select snapshot_json from derived_research_view_revisions where view_id=?1 and revision=1',[created.id]));assert.deepEqual(snapshot,[Buffer.from(DerivedResearchViewDraftSerde.encode(draft)).toString('utf8')]);
  // The selected historical input survives a change to the current matrix cell.
  await withDb(f.store,db=>db.run('update evidence_matrix_cells set current_revision=2 where id=?1',[requireFixtureValue(draft.inputs[0]).objectId]));draft.id=created.id;draft.expectedRevision=1n;requireFixtureValue(draft.items[0]).text='Human revision Ω';draft.reviewState='accepted';const changed=await save(f,structuredClone(draft));assert.equal(changed.revision,2n);assert.deepEqual(changed.inputs,created.inputs);assert.equal(changed.generatedAt,created.generatedAt);assert.equal(changed.createdAt,created.createdAt);assert.deepEqual(await list(f),[changed]);
  const error=await rejected(save(f,draft));assert.equal(error.code,'revision_conflict');assert.equal(error.currentRevision,2n);f=await reopenActualFixture(f,false);assert.deepEqual(await list(f),[changed]);assert.deepEqual(await counts(f),[1,2]);await close(f);
});
test('actual_package_derived_views_preserve_original_validation_order_and_scope',requiresPackage,async t=>{
  const[f,draft]=await setup(t),created=await save(f,structuredClone(draft));for(const[kind,message]of[[0,'派生研究视图参数无效'],[1,'派生视图输入无效'],[2,'派生视图输入修订不在项目范围内'],[3,'派生视图条目必须由所选输入证据支持'],[4,'派生视图不能移动到另一项目'],[5,'新派生视图不能携带预期版本']]as const){const invalid=copyDto(draft);
    switch(kind){case 0:invalid.title='';requireFixtureValue(invalid.inputs[0]).objectKind='other';break;case 1:requireFixtureValue(invalid.inputs[0]).objectKind='other';break;case 2:requireFixtureValue(invalid.inputs[0]).objectRevision=999n;break;case 3:requireFixtureValue(invalid.items[0]).evidenceAnchorIds=['unselected-anchor'];break;case 4:await withDb(f.store,async db=>{await db.run("insert into research_projects(id,title,summary,created_at) values('other','Other','','now')");await db.run("insert into project_items(project_id,item_id,added_at) values('other','paper','now'),('other','matrix-second','now')");await db.run("update evidence_matrices set project_id='other'");});invalid.projectId='other';invalid.id=created.id;invalid.expectedRevision=1n;break;default:await withDb(f.store,db=>db.run("update evidence_matrices set project_id='matrix-project'"));invalid.expectedRevision=9n;}
    const error=await rejected(save(f,invalid));assert.ok(error.message.includes(message),String(kind)+': '+error.message);assert.deepEqual(await counts(f),[1,1]);
  }await close(f);
});
test('actual_package_derived_views_history_failure_rolls_back_create_and_update',requiresPackage,async t=>{
  for(const update of[false,true]){let[f,draft]=await setup(t);const original=update?await save(f,structuredClone(draft)):null;if(original){draft.id=original.id;draft.expectedRevision=1n;draft.title='Rejected title';}
    await withDb(f.store,db=>db.exec("create temp trigger synthetic_derived_history_failure before insert on derived_research_view_revisions begin select raise(abort,'private-derived-content'); end;"));const error=await rejected(save(f,draft));assert.equal(error.code,'storage_error');assert.equal(must(error.derivedView).outcome,'RolledBack');assert.ok(!Buffer.from(encodeJsonValue(error.toJSON())).toString('utf8').includes('private-derived-content'));
    f=await reopenActualFixture(f,false);assert.deepEqual(await list(f),original?[original]:[]);assert.deepEqual(await counts(f),update?[1,1]:[0,0]);await close(f);
  }
});
test('actual_package_derived_views_unknown_settlement_fences_then_normal_reopen_recovers',requiresPackage,async t=>{
  for(const rollback of[false,true]){let[f,draft]=await setup(t);await withDb(f.store,async db=>{if(rollback){await db.exec("create temp trigger synthetic_derived_failure before insert on derived_research_view_revisions begin select raise(abort,'private-derived'); end;");originalSql(db).authorizer(context=>context.action.kind==='Transaction'&&context.action.operation==='Rollback'?"deny":"allow");}else originalSql(db).commitHook(()=>true);});
    const error=await rejected(save(f,draft)),diagnostic=must(error.derivedView);assert.equal(diagnostic.outcome,'Unknown');assert.equal(diagnostic.rollbackError!=null,rollback);parseUuid(must(diagnostic.objectId));assert.ok(error.operationId);assert.ok(error.message.includes('禁止自动重试'));await assert.rejects(f.store.connection());f=await reopenActualFixture(f,true);assert.deepEqual(await counts(f),[0,0]);await close(f);
  }
});
test('actual_package_derived_views_committed_readback_keeps_identity_without_replay',requiresPackage,async t=>{
  let[f,draft]=await setup(t);await withDb(f.store,db=>db.exec("create temp trigger synthetic_derived_readback after insert on derived_research_view_revisions begin update derived_research_views set inputs_json='{}' where id=new.view_id; end;"));const error=await rejected(save(f,draft)),diagnostic=must(error.derivedView);assert.equal(diagnostic.outcome,'Committed');const id=must(diagnostic.objectId);assert.ok(error.message.includes('已提交')&&error.message.includes('禁止自动重放'));assert.deepEqual(await counts(f),[1,1]);f=await reopenActualFixture(f,false);assert.deepEqual(await withDb(f.store,db=>rowValues(db,'select id,inputs_json from derived_research_views')),[id,'{}']);assert.deepEqual(await counts(f),[1,1]);await close(f);
});
