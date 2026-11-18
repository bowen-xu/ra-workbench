// Original child_creation/status.rs inline cleanup identity test.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {cleanupIntent} from '../../../../src/agent/child-creation/status.mts';
import {uuidV5} from '../../../../src/agent/runtime/uuid.mts';
import {wire} from '../responses-continuation-original/fixture.mts';
test('cleanup_intent_is_bound_to_the_original_child_and_version',()=>{
  const child=randomUUID(),request=randomUUID(),requestBytes=Buffer.from(request.replaceAll('-',''),'hex');
  const operation=uuidV5(child,Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'),requestBytes]));
  const detail={resultId:child,requestId:request,childArchiveIntentVersion:1n,childArchiveOperationId:operation,childArchiveExpectedWatermark:7n};
  const make=value=>[`tool_outcome_unknown: ${wire(value)}`,'recovery'] as const;
  const command=cleanupIntent(make(detail),child);assert.ok(command);assert.equal(command.operation_id,operation);assert.equal(command.expected_watermark,7n);
  assert.equal(cleanupIntent(make(detail),randomUUID()),null);
  for(const [key,bad]of [['childArchiveIntentVersion',2n],['childArchiveOperationId',randomUUID()],['childArchiveExpectedWatermark',9007199254740992n]])
    assert.throws(()=>cleanupIntent(make({...detail,[key]:bad}),child),error=>error.kind==='IdentityMismatch');
  const legacy={...detail};delete legacy.childArchiveIntentVersion;assert.equal(cleanupIntent(make(legacy),child),null);
});
