import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Original paper_reading_shared_transport/tool_loop_tests.rs, c54f796. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ModelTransport, type ModelRequest, type ModelStream, type ModelStreamEvent, type ToolCall} from '@research-assistant/agent-core/model';
import {ToolExecutor, type ToolOutput} from '@research-assistant/agent-core/runner';
import {consumeVisionStream} from '../../../../src/ai/paper-reading-shared-transport.mts';
import {json} from '../provider-original/fixture.mts';

class Stream implements ModelStream, AsyncDisposable {
  constructor(readonly events: ModelStreamEvent[]) {}
  async next(): Promise<ModelStreamEvent | null> {return this.events.shift() ?? null;}
  async [Symbol.asyncDispose](): Promise<void> {this.events.length = 0;}
}
class Transport extends ModelTransport {
  readonly requests: ModelRequest[] = [];
  constructor(readonly responses: ModelStreamEvent[][]) {super();}
  capabilities() {return {vision: false, tools: true, parallelTools: false, reasoningEfforts: []};}
  async start(request: ModelRequest): Promise<Stream> {this.requests.push(request); const events = this.responses.shift(); assert.ok(events); return new Stream(events);}
}
class RepairTools extends ToolExecutor {
  calls = 0;
  validate(_call: ToolCall): void {}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {
    const index = this.calls++; assert.equal(call.name, index === 0 ? 'research_read_file' : 'research_apply_patch');
    const content = index === 0 ? '{"text":"","revision":0}' : index === 1
      ? '{"status":"invalid","draftRevision":1,"errors":["evidenceQuotes missing"]}' : '{"status":"applied","revision":1}';
    return {content, is_error: index === 1};
  }
}
function model() {return {providerId: 'fixture', modelId: 'tool-repair', revision: null};}
function response(index: number, name: string | null): ModelStreamEvent[] {
  const events: ModelStreamEvent[] = [{kind: 'started', responseId: `response-${index}`, actualModel: model()}];
  if (name !== null) {
    const callId = `call-${index}`; events.push({kind: 'toolCallStarted', callId, name},
      {kind: 'toolArgumentsDelta', callId, delta: json({patch: 'a valid exact patch'})}, {kind: 'toolCallCompleted', callId},
      {kind: 'completed', reason: 'toolCalls', endTurn: null});
  } else events.push({kind: 'textDelta', text: 'Saved successfully'}, {kind: 'completed', reason: 'stop', endTurn: null});
  return events;
}
test('structured_transport_allows_read_invalid_write_and_same_turn_repair', async () => {
  const transport = new Transport([response(0, 'research_read_file'), response(1, 'research_apply_patch'), response(2, 'research_apply_patch'), response(3, null)]), tools = new RepairTools();
  const request: ModelRequest = {capturedHistory: null, requestId: randomUUID(), model: model(), messages: [{kind: 'user', content: [{kind: 'text', text: 'Edit this managed object'}], sourceItemId: null}],
    tools: ['research_read_file', 'research_apply_patch'].map(name => ({namespace: null, name, description: name, parameters: {type: 'object'}})),
    maxOutputTokens: 8000, parallelToolCalls: false, reasoningEffort: null};
  const result = await consumeVisionStream(transport, request, null, null, 'fixture', null, null, tools);
  assert.equal(result.content, 'Saved successfully'); assert.equal(result.inputTokens, null); assert.equal(result.outputTokens, null);
  assert.equal(tools.calls, 3); assert.equal(transport.requests.length, 4);
  assert.ok(requireFixtureValue(transport.requests[2]).messages.some(message => message.kind === 'toolResult' && message.content.includes('evidenceQuotes missing')));
});
