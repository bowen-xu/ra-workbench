// Original execution/resource_context/tests.rs, five complete authority/compaction tests.
// Permissions rendering contract adapted from Codex e363b08c, Copyright 2025 OpenAI, Apache-2.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {ContextText,SubmissionInput} from '@research-assistant/agent-core/submission';
import type {ModelMessage} from '@research-assistant/agent-core/model';

import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {ResourceContext,decode,forCompaction,OPEN,CLOSE} from '../../../../src/agent/execution/resource-context.mts';
import {wire,parse} from '../responses-continuation-original/fixture.mts';
import {mutable,record} from '../model-contracts-original/fixture.mts';
function grant(id:string):ContextText {
  return {sourceId:`resource:${id}`,kind:'source',resourceId:id,revision:'grant-identity',
    anchor:wire({content:'resourceGrant',resource:{kind:'sourceMetadata',resourceId:id},contextAccess:'readOnly'}),
    text:wire({label:id,content:'body not loaded'})};
}
function first(text:string) {const decoded=decode(text);assert.ok(decoded);const descriptor=decoded.values().next().value;assert.ok(descriptor);return descriptor;}
test('model_receives_object_ids_and_access_without_internal_policy_or_inventory',()=>{
  const source=mutable(grant('scope'));
  source.anchor=wire({content:'resourceGrant',resource:{kind:'sourceGroup',resourceId:'source',newMemberAccess:'readWrite',parts:[{
    resource:{kind:'sourceNotes',resourceId:'source',excludedNoteIds:['excluded']},label:'Private note name',selected:true,access:'readWrite'}]},contextAccess:'readWrite'});
  source.text='Private inventory and display names';
  const text=new ResourceContext().update([source]);assert.ok(text);assert.ok(text.includes('source')&&text.includes('readWrite'));
  for(const hidden of ['Private','parts','excludedNoteIds','anchor','revision'])assert.ok(!text.includes(hidden),hidden);
  assert.ok(decode(text));const descriptor=first(text);
  assert.ok(descriptor.overrides.some(part=>record(part.resource).resourceId==='excluded'&&!part.selected));
});
test('exceptions_use_exact_ids_and_paths_and_read_only_groups_hide_write_preferences',()=>{
  const project=randomUUID(),source=mutable(grant(project));
  const resource={kind:'workspace',resourceId:project,groupAccess:'readWrite',newMemberAccess:'readWrite',parts:[
    {resource:{kind:'workspaceFile',resourceId:project,path:'main.tex'},label:'Private title',access:'readWrite',selected:true},
    {resource:{kind:'workspaceFile',resourceId:project,path:'sections/fixed.tex'},label:'Private title',access:'readOnly',selected:true},
  ]};
  source.anchor=wire({content:'resourceGrant',resource,contextAccess:'readWrite'});
  const scope=new ResourceContext();let text=scope.update([mutable(source)]);assert.ok(text);let descriptor=first(text);
  assert.equal(descriptor.overrides.length,1);assert.deepEqual(descriptor.overrides[0]!.resource,{kind:'workspaceFile',resourceId:project,path:'sections/fixed.tex'});
  assert.ok(!text.includes('Private title')&&!text.includes('main.tex'));
  const anchor=record(parse(source.anchor!));record(anchor.resource!).groupAccess='readOnly';anchor.contextAccess='readOnly';source.anchor=wire(anchor);
  text=scope.update([source]);assert.ok(text);descriptor=first(text);assert.equal(descriptor.access,'readOnly');assert.deepEqual(descriptor.overrides,[]);
});
test('an_old_group_only_fragment_is_replaced_when_the_same_grant_has_a_writable_notes_exception',()=>{
  const old=`${OPEN}${wire([{sourceId:'resource:scope',resource:{kind:'sourceGroup',resourceId:'source'},access:'readOnly'}])}${CLOSE}`;
  const scope=new ResourceContext(decode(old)),source=mutable(grant('scope'));
  source.anchor=wire({content:'resourceGrant',resource:{kind:'sourceGroup',resourceId:'source',newMemberAccess:'readOnly',parts:[{
    resource:{kind:'sourceNotes',resourceId:'source',excludedNoteIds:[]},label:'Notes',selected:true,access:'readWrite'}]},contextAccess:'readOnly'});
  const updated=scope.update([source]);assert.ok(updated);const descriptor=first(updated);
  assert.ok(descriptor.overrides.some(part=>isDeepStrictEqual(part.resource,{kind:'sourceNotes',resourceId:'source'})&&part.access==='readWrite'));
  assert.equal(scope.update([source]),null);
});
test('equal_authority_emits_nothing_and_revocation_explicitly_clears_previous_scope',()=>{
  const scope=new ResourceContext();assert.equal(scope.update([]),null);const a=grant('a'),b=grant('b');
  assert.notEqual(scope.update([mutable(a),mutable(b)]),null);assert.equal(scope.update([b,mutable(a)]),null);
  const changed=mutable(a),anchor=record(parse(changed.anchor!));anchor.contextAccess='readWrite';changed.anchor=wire(anchor);
  const text=scope.update([changed]);assert.ok(text);assert.ok(text.includes('readWrite'));
  const revoked=scope.update([]);assert.ok(revoked);assert.deepEqual(decode(revoked),new Map());
  assert.ok(revoked.includes('replaces earlier resource scopes'));assert.equal(scope.update([]),null);assert.notEqual(scope.update([a]),null);
});
test('compaction_restores_full_current_scope_even_when_ordinary_turn_has_no_update',()=>{
  const input:SubmissionInput={remoteCompactionV2:null,text:'Explain',userInput:[],skillInstructions:[],instructions:[],instructionConfigs:[],skills:[],
    model:{providerId:'fixture',modelId:'fixture',revision:null},reasoningEffort:null,serviceTier:null,context:[grant('a')]};
  const submission:SubmissionRecord={conversation_id:randomUUID(),request_id:randomUUID(),turn_id:randomUUID(),context_snapshot_id:randomUUID(),input};
  const scope=new ResourceContext().full(submission.input.context);assert.ok(scope);
  const source:ModelMessage[]=[{kind:'user',content:[{kind:'text',text:scope}],sourceItemId:null}],
    fresh:ModelMessage[]=[{kind:'user',content:[{kind:'text',text:'current request'}],sourceItemId:null}];
  const rebuilt=forCompaction(submission,null,source,fresh,true);const first=rebuilt[0],second=rebuilt[1];
  assert.ok(first?.kind==='user'&&first.content[0]?.kind==='text'&&first.content[0].text===scope);
  assert.ok(second?.kind==='user'&&second.content[0]?.kind==='text'&&second.content[0].text==='current request');
  assert.deepEqual(forCompaction(submission,null,source,rebuilt,true),rebuilt);
});
