// Original tests/runner/child_creation_intent.rs assertion, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, TurnRunner, RunError, type TurnEventSink, type ToolOutput} from '@research-assistant/agent-core/runner';
import {childSubmissionRequestId, type CreateBoundConversation} from '@research-assistant/agent-core/conversation';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {setup, Sink, uuid, answer, begin, limits, errorCode} from './fixture.mts';
class CreatingTool extends ToolExecutor {
  starts = 0n; constructor(readonly sink: Sink, readonly intent: CreateBoundConversation) {super();}
  validate(): void {} override childCreationIntent(): CreateBoundConversation {return structuredClone(this.intent);}
  async authorizeAndExecute(): Promise<ToolOutput> {
    const turn = this.sink.projection.turn(uuid(2)); assert.deepEqual(turn?.childCreationIntents.values().next().value, this.intent);
    assert.equal(turn?.childSubmissionRequests.values().next().value, childSubmissionRequestId(this.intent.id)); this.starts++; return {content: 'created', is_error: false};
  }
}
class RejectPrepared implements TurnEventSink {
  constructor(readonly sink: Sink) {} async emit(payload: EventPayload): Promise<void> {if (payload.type === 'childCreationPrepared') throw new RunError('EventSink'); await this.sink.emit(payload);}
}
test('intent_is_durable_before_child_creation_and_failure_prevents_execution', async () => {
  for (const reject of [false, true]) {
    const f = setup([[begin(), {kind: 'toolCallStarted', callId: 'child-call', name: 'research_spawn_subtask'}, {kind: 'toolArgumentsDelta', callId: 'child-call', delta: '{}'},
      {kind: 'toolCallCompleted', callId: 'child-call'}, {kind: 'completed', reason: 'toolCalls', endTurn: null}], answer()]);
    const intent: CreateBoundConversation = {operation_id: uuid(21), id: uuid(22), binding: {kind: 'paper', resourceId: ' original paper '}};
    const tool = new CreatingTool(f.sink, intent), sink = reject ? new RejectPrepared(f.sink) : f.sink;
    const operation = new TurnRunner({...f, tools: tool, sink, limits: limits()}).run(uuid(2), {...f.request, tools: f.request.tools.map(definition => ({...definition, name: 'research_spawn_subtask'}))});
    if (reject) {await assert.rejects(operation, errorCode('EventSink')); assert.equal(tool.starts, 0n); assert.equal(f.transport.requests.length, 1);} else {await operation; assert.equal(tool.starts, 1n);}
  }
});
