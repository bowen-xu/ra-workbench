// Original steering_contract.rs inline same-turn structured error contract.
import test from'node:test';import assert from'node:assert/strict';import{SteeringError}from'@research-assistant/agent-core/steering';import{SteerError}from'../../../../src/agent/steering-contract.mts';
test('non_steerable_task_has_a_structured_wire_error',()=>{const error=SteerError.from(new SteeringError('NotSteerable',{taskKind:'compact'}));assert.deepEqual(error.toJSON(),{code:'notSteerable',taskKind:'compact'});});
