import {record} from '../model-contracts-original/fixture.mts';
import {borrowMutable} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original child_submission.rs two tests, preserving complete diagnostic identity.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {CatalogError,CatalogMutationError,CatalogDataFailure,childSubmissionRequestId} from '@research-assistant/agent-core/conversation';
import {SubmissionFailure,uncertain,toolError} from '../../../../src/agent/child-submission.mts';
import {CatalogMutationCommandError} from '../../../../src/agent/catalog-commands.mts';
import {uuidV5} from '../../../../src/data-interface/operation-identity.mts';
test('validation_before_receipt_lookup_does_not_authorize_cleanup',()=>{
  assert.ok(uncertain(new CatalogMutationError(new CatalogError('InvalidInput'))));assert.ok(uncertain(new CatalogMutationError(new CatalogError('NotFound'))));
});
test('recovery_diagnostic_is_bound_to_the_original_child_request_and_operation',()=>{
  const child=randomUUID(),request=childSubmissionRequestId(child),operation=uuidV5(child,Buffer.from('agent.child.submission.persist:v1'));
  const failure=new SubmissionFailure(child,request,operation,new CatalogMutationCommandError('Data',new CatalogDataFailure('Unknown',{
    operationId:operation,epoch:null,sqlFence:null,phase:'commit',sqliteCode:'ConstraintViolation',sqliteExtendedCode:787,safeCause:'sql_commit_outcome_unknown'})));
  const diagnostic=toolError(failure,child,randomUUID(),randomUUID(),randomUUID());
  assert.equal(diagnostic.code,'ToolOutcomeUnknownDiagnostic');assert.ok(diagnostic.diagnostic);const wire=diagnostic.diagnostic.toValue();
  assert.equal(record(must(wire)).requestId,request);assert.equal(record(must(wire)).journalRequestId,operation);assert.equal(record(must(wire)).resultId,child);
  assert.equal(record(must(wire)).sqliteExtendedCode,787n);
  borrowMutable(failure).requestId=randomUUID();assert.equal(toolError(failure,child,randomUUID(),randomUUID(),randomUUID()).code,'ToolOutcomeUnknown');
});
