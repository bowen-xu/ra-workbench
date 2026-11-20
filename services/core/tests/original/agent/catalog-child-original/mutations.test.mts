import {SqlImmediateFailureSerde} from '../../../../src/data-interface/sql-immediate/types.mts';
import {decode} from './wire-fixture.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original catalog_commands creation2/rename3/archive1, preserving all wire validation.
import test from 'node:test';import assert from 'node:assert/strict';
import {readShape,writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {ArchiveRequestSerde} from '../../../../src/agent/catalog-commands/archive.mts';
import {CreateBoundRequestSerde} from '../../../../src/agent/catalog-commands/creation.mts';
import {RenameRequestSerde} from '../../../../src/agent/catalog-commands/rename.mts';
import {CatalogCommandError,CatalogMutationProofDto,CatalogMutationProofDtoSerde,CatalogMutationStatusResponse,CatalogMutationStatusResponseSerde} from '../../../../src/agent/catalog-commands.mts';
import {mutable} from '../model-contracts-original/fixture.mts';
import {CatalogDataFailure} from '@research-assistant/agent-core/conversation';
import {CatalogMutationCommandError,CatalogMutationCommandErrorSerde,CatalogMutationStatusDto,CatalogMutationStatusDtoSerde} from '../../../../src/agent/catalog-commands.mts';
import {SqlImmediateFailure,SqlImmediateDiagnostic} from '../../../../src/data-interface/index.mts';
test('proof_has_only_immutable_identity_and_decimal_fence_without_current_metadata',()=>{
  const proof={operation_id:'00000000-0000-0000-0000-000000000001',conversation_id:'00000000-0000-0000-0000-000000000002',epoch:'00000000-0000-0000-0000-000000000003',sql_fence:18446744073709551615n,replayed:true};
  const value=writeShape(CatalogMutationProofDtoSerde.shape,CatalogMutationProofDto.new(proof,'agent.conversation.rename'));
  assert.deepEqual(value,{schemaVersion:1n,operationId:proof.operation_id,conversationId:proof.conversation_id,family:'agent.conversation.rename',epoch:proof.epoch,sqlFence:'18446744073709551615',replayed:true,result:null});
  assert.deepEqual(writeShape(CatalogMutationStatusDtoSerde.shape,CatalogMutationStatusDto.new({kind:'committed',proof},'agent.conversation.rename')),{type:'committed',proof:value});
});
test('data_diagnostic_preserves_existing_sql_failure_wire_and_domain_literals',()=>{
  const diagnostic={operationId:'00000000-0000-0000-0000-000000000001',epoch:'00000000-0000-0000-0000-000000000003',sqlFence:'18446744073709551615',
    phase:'commit',sqliteCode:'SystemIoFailure',sqliteExtendedCode:10,safeCause:'sql_commit_result_unknown'};
  const nativeDiagnostic=SqlImmediateDiagnostic.forOperation(diagnostic.operationId,{epoch:diagnostic.epoch,position:BigInt(diagnostic.sqlFence)},diagnostic.phase,diagnostic.safeCause);nativeDiagnostic.sqliteCode=diagnostic.sqliteCode;nativeDiagnostic.sqliteExtendedCode=diagnostic.sqliteExtendedCode;
  const native=new SqlImmediateFailure('Unknown',nativeDiagnostic);
  const error=new CatalogMutationCommandError('Data',new CatalogDataFailure('Unknown',diagnostic));
  assert.deepEqual(writeShape(CatalogMutationCommandErrorSerde.shape,error),{code:'storage',reason:writeShape(SqlImmediateFailureSerde.shape,native)});
  assert.deepEqual(writeShape(CatalogMutationCommandErrorSerde.shape,new CatalogMutationCommandError('Domain',new CatalogCommandError('Conflict'))),'conflict');
});
test('request_requires_independent_operation_identity_and_preserves_raw_binding',()=>{
  const value={operationId:'00000000-0000-0000-0000-000000000001',id:'00000000-0000-0000-0000-000000000002',binding:{kind:'readingNote',resourceId:' original '}};
  const command=decode(CreateBoundRequestSerde,value).decode();assert.equal(command.binding.kind,'readingNote');assert.equal(command.binding.resourceId,' original ');
  for(const field of ['operationId','id','binding']){const bad=record(mutable(value));delete bad[field];assert.throws(()=>decode(CreateBoundRequestSerde,bad));}
  assert.throws(()=>decode(CreateBoundRequestSerde,{...value,force:true}));
});
test('proof_and_status_use_creation_family_and_exact_decimal_fence_without_metadata',()=>{
  const proof={operation_id:'00000000-0000-0000-0000-000000000001',conversation_id:'00000000-0000-0000-0000-000000000002',epoch:'00000000-0000-0000-0000-000000000003',sql_fence:18446744073709551615n,replayed:true};
  const value=CatalogMutationProofDto.new(proof,'agent.conversation.create_bound');
  const encoded=writeShape(CatalogMutationProofDtoSerde.shape,value);
  assert.deepEqual(encoded,{schemaVersion:1n,operationId:proof.operation_id,conversationId:proof.conversation_id,family:'agent.conversation.create_bound',epoch:proof.epoch,sqlFence:'18446744073709551615',replayed:true,result:null});
  const status=CatalogMutationStatusResponse.new(proof.operation_id,proof.conversation_id,{kind:'committed',proof},'agent.conversation.create_bound');
  assert.deepEqual(record(must(writeShape(CatalogMutationStatusResponseSerde.shape,status))).status,{type:'committed',proof:encoded});
});
test('request_requires_operation_identity_keeps_raw_text_and_allows_opaque_expected_title',()=>{
  const expected='旧'.repeat(200)+'\0',value={operationId:'00000000-0000-0000-0000-000000000001',id:'00000000-0000-0000-0000-000000000002',expectedTitle:expected,title:' B '};
  const command=decode(RenameRequestSerde,value).decode();assert.equal(command.expected_title,expected);assert.equal(command.title,' B ');
  const missing:Record<string,JsonValue>={...value};delete missing.operationId;assert.throws(()=>decode(RenameRequestSerde,missing));assert.throws(()=>decode(RenameRequestSerde,{...value,extra:true}));
});
test('archive_wire_requires_original_identity_and_exact_watermark_shape',()=>{
  const request={operationId:crypto.randomUUID(),id:crypto.randomUUID(),archived:true,expectedWatermark:0n};
  decode(ArchiveRequestSerde,request).decode();
  for(const [key,value]of [['operationId','00000000-0000-0000-0000-000000000000'],['expectedWatermark',null],['expectedWatermark',9007199254740992n]] as const)assert.throws(()=>decode(ArchiveRequestSerde,{...request,[key]:value}).decode());
  assert.throws(()=>decode(ArchiveRequestSerde,{...request,archived:false}).decode());
  decode(ArchiveRequestSerde,{...request,archived:false,expectedWatermark:null}).decode();
  for(const archived of [true,false])assert.throws(()=>decode(ArchiveRequestSerde,{operationId:request.operationId,id:request.id,archived}));
  assert.throws(()=>decode(ArchiveRequestSerde,{id:request.id,archived:true}));
});
