/** Entire bounded_text_once.rs transport fixture plus original single-response case. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ModelTransport, type ModelRequest, type ModelStreamEvent, type ModelStream} from '@research-assistant/agent-core/model';
import {consume} from '../../../../src/ai/bounded-text-once.mts';
import {isSupportedAiTask} from '../../../../src/ai/commands.mts';
class Stream implements ModelStream {
  constructor(readonly events: ModelStreamEvent[]) {}
  async next() {return this.events.shift() ?? null;}
  async [Symbol.asyncDispose](): Promise<void> {this.events.length = 0;}
}
class Transport extends ModelTransport {
  calls = 0;
  constructor(readonly tool: ModelStreamEvent | null) {super();}
  capabilities() {return {vision: false, tools: false, parallelTools: false, reasoningEfforts: []};}
  async start(request: ModelRequest): Promise<Stream> {
    this.calls++; assert.equal(request.tools.length, 0);
    const event: ModelStreamEvent = this.tool === null ? {kind: 'textDelta', text: 'Answer'} : structuredClone(this.tool);
    return new Stream([{kind: 'started', responseId: 'r', actualModel: request.model}, event, {kind: 'completed', reason: this.tool === null ? 'stop' : 'toolCalls', endTurn: null}]);
  }
}
test('single_response_never_enters_a_tool_loop_or_retries', async () => {
  const cases: (ModelStreamEvent | null)[] = [null, {kind: 'toolCallStarted', callId: 'bad', name: 'read_file'},
    {kind: 'outputItemDone', item: {canonicalItemId: null, native: null, normalized: {type: 'toolCall', callId: 'bad', name: 'read_file', rawArgumentsJson: '', namespace: null}}}];
  for (const tool of cases) {
    const transport = new Transport(tool), request: ModelRequest = {capturedHistory: null, requestId: randomUUID(), model: {providerId: 'fixture', modelId: 'test', revision: null},
      messages: [], tools: [], maxOutputTokens: 700, parallelToolCalls: false, reasoningEffort: null};
    let failed = false; try {await consume(transport, request);} catch {failed = true;}
    assert.equal(failed, tool !== null); assert.equal(transport.calls, 1);
  }
});
test('production_entrypoint_allows_core_diagnostic_and_plugin_declared_tasks', () => {
  assert.ok(isSupportedAiTask('provider_diagnostic'));
  assert.equal(isSupportedAiTask('unknown'), false);
  const storeWithPlugin = {aiTasks: () => ({has: (kind: string) => kind === 'plugin_custom_task'})} as unknown as Parameters<typeof isSupportedAiTask>[1];
  assert.ok(isSupportedAiTask('plugin_custom_task', storeWithPlugin));
  assert.equal(isSupportedAiTask('unregistered_task', storeWithPlugin), false);
});
