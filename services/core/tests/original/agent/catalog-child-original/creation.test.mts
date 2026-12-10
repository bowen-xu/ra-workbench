import {retainDatabase,closeDatabase} from './sql-fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original child_creation/tests.rs four tests; no model or spawn RPC.
import test from 'node:test';import assert from 'node:assert/strict';
import {readShape,writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {ItemKindSerde,type ItemKind} from '@research-assistant/agent-core/protocol';
import {SqliteConversationCatalog} from '../../../../src/agent/repository.mts';
import {workspaceToolChildId,sourceToolChildId,noteToolChildId,intent,Host,create} from '../../../../src/agent/child-creation.mts';
import {RESOURCE,command,open,temporary} from './fixture.mts';
import {uuidV5} from '../../../../src/data-interface/operation-identity.mts';
test('workspace_tool_child_identity_is_rebuilt_from_the_accepted_call',()=>{
  const turn='00000000-0000-0000-0000-000000000046',provider='call:复现/1';
  const accepted:ItemKind={type:'toolCall',callId:'00000000-0000-0000-0000-000000000047',name:'research_spawn_subtask',providerCallId:provider,namespace:null};
  const restored=ItemKindSerde.decode(ItemKindSerde.encode(accepted));assert.ok(restored.type==='toolCall');
  const child=workspaceToolChildId(turn,provider);assert.equal(child,workspaceToolChildId(turn,must(restored.providerCallId)));
  assert.notEqual(child,workspaceToolChildId(turn,'call:复现/2'));assert.notEqual(child,workspaceToolChildId('00000000-0000-0000-0000-000000000048',provider));
  assert.deepEqual(intent(child,command(Host.Workspace).binding,Host.Workspace),intent(workspaceToolChildId(turn,must(restored.providerCallId)),command(Host.Workspace).binding,Host.Workspace));
});
test('source_and_note_tool_child_identities_are_stable_and_host_scoped',()=>{
  const turn='00000000-0000-0000-0000-000000000046',call='same-call',source=sourceToolChildId(turn,call),note=noteToolChildId(turn,call);
  assert.equal(source,sourceToolChildId(turn,call));assert.equal(note,noteToolChildId(turn,call));assert.notEqual(source,note);
  assert.notEqual(source,workspaceToolChildId(turn,call));assert.notEqual(note,noteToolChildId(turn,'another-call'));assert.notEqual(note,noteToolChildId('00000000-0000-0000-0000-000000000047',call));
});
test('child_creation_phases_are_stable_distinct_and_preserve_raw_binding',()=>{
  const workspace=command(Host.Workspace),source=command(Host.Source),note=command(Host.Note);
  assert.deepEqual(workspace,command(Host.Workspace));assert.deepEqual(source,command(Host.Source));assert.deepEqual(note,command(Host.Note));
  for(const [value,phase]of [[workspace,'agent.workspace_child.create_bound:v1'],[source,'agent.reading_child.create_bound:v1'],[note,'agent.note_child.create_bound:v1']] as const){
    assert.equal(must(value).operation_id,uuidV5(must(value).id,Buffer.from(phase)));assert.notEqual(must(value).operation_id,must(value).id);assert.equal(must(value).binding.resourceId,RESOURCE);}
  assert.notEqual(workspace.operation_id,source.operation_id);assert.notEqual(workspace.operation_id,note.operation_id);assert.notEqual(source.operation_id,note.operation_id);
});
test('managed_child_creation_returns_its_phase_proof_and_replays_without_submitting',async t=>{
  const db=(await open(temporary(t))),catalog=new SqliteConversationCatalog(db),original=command(Host.Note),proof=await create(catalog,original);await using retained=retainDatabase(db);
  assert.equal(proof.operation_id,original.operation_id);assert.equal(proof.conversation_id,original.id);assert.equal(proof.sql_fence,0n);assert.ok(!proof.replayed);
  const replay={...proof,replayed:true};assert.deepEqual(await create(catalog,original),replay);
  assert.deepEqual(await catalog.createBoundStatus(original),{kind:'committed',proof:replay});assert.equal((await catalog.read(original.id,original.binding)).durable_count,0n);await closeDatabase(db);
});
