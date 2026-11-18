// Original tasks/reservation.rs batch_tests inline capacity test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {AgentTaskRegistry,MAX_TASKS} from '../../../../src/agent/tasks.mts';
import {registryFailure} from './task-fixture.mts';
const fromNumber=(value:number)=>ConversationId.fromUuid(`00000000-0000-0000-0000-${value.toString(16).padStart(12,'0')}`);
test('batch_reservations_do_not_consume_unrelated_task_capacity',()=>{
  const registry=new AgentTaskRegistry(),held=[];
  for(let n=1;n<=MAX_TASKS+10;n++)held.push(registry.reserveIdleForBatch(fromNumber(n)));
  const unrelated=registry.reserveIdle(fromNumber(1000));unrelated[Symbol.dispose]();
  assert.throws(()=>registry.reserveIdleForBatch(fromNumber(1)),registryFailure('Active'));
  for(const reservation of held)reservation[Symbol.dispose]();
});
