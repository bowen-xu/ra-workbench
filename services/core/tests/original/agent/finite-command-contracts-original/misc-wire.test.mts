import {RetrievalContextError} from '../../../../src/agent/retrieval-context.mts';
// Complete original inline export, compile, recovery, selection, status and undo contracts.
import test from 'node:test';import assert from 'node:assert/strict';
import {ExportCommandError,ExportRequest,ExportRequestSerde} from '../../../../src/agent/export-commands.mts';
import {RetrievalSelection} from '../../../../src/agent/retrieval-context.mts';import {status} from '../../../../src/agent/subtask-commands.mts';
import {RequestSerde as UndoRestorationRequestSerde} from '../../../../src/agent/workspace-application-commands/undo-restoration.mts';import {from,to,id,nil,randomUUID} from './fixture.mts';
test('export_request_accepts_only_an_explicit_non_nil_conversation',()=>{const identity=id(1),valid={conversationId:identity};assert.equal(from(ExportRequestSerde,valid).identity(),identity);for(const invalid of [{},{conversationId:'invalid'},{conversationId:identity,destinationPath:'/tmp/file.json'},{conversationId:identity,resume:true}])assert.throws(()=>from(ExportRequestSerde,invalid));assert.throws(()=>new ExportRequest(nil).identity(),error=>error instanceof ExportCommandError&&error.kind==='InvalidInput');});
test('selection_validation_is_bounded',()=>{new RetrievalSelection('trace-1','query').validate();assert.throws(()=>new RetrievalSelection('trace-1','\n').validate(),error=>error instanceof RetrievalContextError&&error.kind==='Invalid');});
test('status_is_stable_for_projection',()=>{assert.equal(status('recovery_required'),'recovery_required');});
test('undo_restoration_rejects_unknown_fields_at_both_levels',()=>{const scope={conversationId:randomUUID(),manuscriptId:randomUUID(),proposalId:randomUUID(),operationId:randomUUID()},valid={originalScope:scope,request:{scope,action:'read',path:'main.tex'}};from(UndoRestorationRequestSerde,valid);
  const outer={...valid,extra:true},inner={...valid,request:{...valid.request,extra:true}},action={...valid,request:{...valid.request,action:'apply'}};for(const value of [outer,inner,action])assert.throws(()=>from(UndoRestorationRequestSerde,value));});
