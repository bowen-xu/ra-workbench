// Run with node --experimental-transform-types --test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  ModelTransport,
  type ModelRequest,
  type ModelStream,
  type ModelStreamEvent,
} from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ToolExecutor } from '@research-assistant/agent-core/runner';
import { AgentCancellation } from '../../src/agent/cancellation.mts';
import { AiError } from '../../src/ai/error.mts';
import { consumeVisionStream } from '../../src/ai/shared-model-transport.mts';

class StaticStream implements ModelStream {
  constructor(private readonly events: ModelStreamEvent[]) {}
  async next(): Promise<ModelStreamEvent | null> {
    return this.events.shift() ?? null;
  }
  async [Symbol.asyncDispose](): Promise<void> {}
}

class MultiTurnToolTransport extends ModelTransport {
  calls = 0;
  constructor(
    private readonly model: ModelIdentity,
    private readonly toolRounds: number,
    private readonly perCallText: string,
    private readonly argumentPayload: string,
    private readonly finalText: string,
  ) {
    super();
  }
  capabilities() {
    return {
      vision: false,
      tools: true,
      parallelTools: false,
      reasoningEfforts: [],
    };
  }
  async start(_request: ModelRequest): Promise<ModelStream> {
    const index = this.calls++;
    const events: ModelStreamEvent[] = [
      { kind: 'started', responseId: `resp-${index}`, actualModel: this.model },
    ];
    if (index < this.toolRounds) {
      const callId = `call-${index}`;
      if (this.perCallText.length > 0) {
        events.push({ kind: 'textDelta', text: this.perCallText });
      }
      events.push(
        { kind: 'toolCallStarted', callId, name: 'inspect_page' },
        { kind: 'toolArgumentsDelta', callId, delta: this.argumentPayload },
        { kind: 'toolCallCompleted', callId },
        { kind: 'completed', reason: 'toolCalls', endTurn: null },
      );
    } else {
      events.push(
        { kind: 'textDelta', text: this.finalText },
        { kind: 'completed', reason: 'stop', endTurn: null },
      );
    }
    return new StaticStream(events);
  }
}

class TextOnlyTransport extends ModelTransport {
  calls = 0;
  constructor(
    private readonly model: ModelIdentity,
    private readonly text: string,
  ) {
    super();
  }
  capabilities() {
    return {
      vision: false,
      tools: false,
      parallelTools: false,
      reasoningEfforts: [],
    };
  }
  async start(_request: ModelRequest): Promise<ModelStream> {
    const index = this.calls++;
    return new StaticStream([
      { kind: 'started', responseId: `text-resp-${index}`, actualModel: this.model },
      { kind: 'textDelta', text: this.text },
      { kind: 'completed', reason: 'stop', endTurn: null },
    ]);
  }
}

class CountingTools extends ToolExecutor {
  executions = 0;
  validate(): void {}
  async authorizeAndExecute() {
    const index = this.executions++;
    return { content: `tool-result-${index}`, is_error: false };
  }
}

function baseRequest(model: ModelIdentity, withTools: boolean): ModelRequest {
  return {
    capturedHistory: null,
    requestId: randomUUID(),
    model,
    messages: [
      {
        kind: 'user',
        content: [{ kind: 'text', text: 'Inspect all sections and summarize.' }],
        sourceItemId: null,
      },
    ],
    tools: withTools
      ? [
          {
            namespace: null,
            name: 'inspect_page',
            description: 'Inspect a page',
            parameters: { type: 'object' },
          },
        ]
      : [],
    maxOutputTokens: 4096,
    parallelToolCalls: false,
    reasoningEffort: null,
  };
}

test('consumeVisionStream allows >20 consecutive tool/model calls and >256-byte tool arguments without budget exhaustion', async () => {
  const model: ModelIdentity = { providerId: 'openai', modelId: 'gpt-5.6-terra', revision: null };
  const toolRounds = 25;
  const largeArgument = JSON.stringify({ query: 'x'.repeat(512) });
  const transport = new MultiTurnToolTransport(
    model,
    toolRounds,
    'step progress ',
    largeArgument,
    'final synthesized answer',
  );
  const tools = new CountingTools();

  const response = await consumeVisionStream(
    transport,
    baseRequest(model, true),
    null,
    null,
    'prepared-agent-responses',
    null,
    null,
    tools,
  );

  assert.equal(response.content, 'final synthesized answer');
  assert.equal(tools.executions, toolRounds);
  assert.equal(transport.calls, toolRounds + 1);
});

test('consumeVisionStream does not fail when cumulative turn output exceeds 8 MiB', async () => {
  const model: ModelIdentity = { providerId: 'openai', modelId: 'gpt-5.6-terra', revision: null };
  const oneMiB = 'a'.repeat(1024 * 1024);
  const toolRounds = 9;
  const transport = new MultiTurnToolTransport(
    model,
    toolRounds,
    oneMiB,
    '{}',
    'completed after large cumulative output',
  );
  const tools = new CountingTools();

  const response = await consumeVisionStream(
    transport,
    baseRequest(model, true),
    null,
    null,
    'prepared-agent-responses',
    null,
    null,
    tools,
  );

  assert.equal(response.content, 'completed after large cumulative output');
  assert.equal(tools.executions, toolRounds);
  assert.equal(transport.calls, toolRounds + 1);
});

test('consumeVisionStream preserves text-only responses and cancellation guardrails', async () => {
  const model: ModelIdentity = { providerId: 'openai', modelId: 'gpt-5.6-terra', revision: null };
  const tools = new CountingTools();

  const ok = await consumeVisionStream(
    new TextOnlyTransport(model, 'plain response'),
    baseRequest(model, false),
    null,
    null,
    'prepared-agent-chat',
    null,
    null,
    tools,
  );
  assert.equal(ok.content, 'plain response');

  await assert.rejects(
    consumeVisionStream(
      new TextOnlyTransport(model, '   '),
      baseRequest(model, false),
      null,
      null,
      'prepared-agent-chat',
      null,
      null,
      tools,
    ),
    (error: unknown) => error instanceof AiError && error.kind === 'Provider' && error.code() === 'invalid_response',
  );

  const cancellation = new AgentCancellation();
  await cancellation.cancel();
  await assert.rejects(
    consumeVisionStream(
      new TextOnlyTransport(model, 'should not run'),
      baseRequest(model, false),
      null,
      cancellation,
      'prepared-agent-chat',
      null,
      null,
      tools,
    ),
    (error: unknown) => error instanceof AiError && error.kind === 'Canceled',
  );
});
