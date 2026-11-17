// Original text_compaction_tests.rs fixture, Workbench c54f796.
import {ModelTransport, type ModelCapabilities, type ModelRequest, type ModelStream, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import type {CompactionRequest} from '../../src/context/compaction-strategy.mts';
import {ownedWait} from './compaction-hooks-fixture.mts';
export const uuid = (value: number): string => `00000000-0000-0000-0000-${value.toString(16).padStart(12, '0')}`;
export const capabilities = (): ModelCapabilities => ({vision: true, tools: true, parallelTools: false, reasoningEfforts: []});
export function request(): CompactionRequest {
  const model = {providerId: 'fixture', modelId: 'model', revision: null};
  return {operation_id: uuid(1), conversation_id: uuid(2), turn_id: uuid(3), history_revision: 12n, phase: 'manual',
    binding: {model, strategy_id: 'fixture.text', state_schema: 1, kind: 'text_summary'}, max_result_bytes: 4096n,
    source: {capturedHistory: null, requestId: uuid(4), model, messages: [
      {kind: 'system', text: 'current research rules'}, {kind: 'user', content: [{kind: 'text', text: 'source: paper:v3#paragraph-4'}], sourceItemId: null},
      {kind: 'assistant', phase: null, content: [], toolCalls: [{namespace: null, rawArgumentsJson: null, callId: 'read-1', name: 'read', arguments: {anchor: 'paragraph-4'}}]},
      {kind: 'toolResult', callId: 'read-1', content: 'verified evidence', isError: false}],
      tools: [{namespace: null, name: 'read', description: 'read source', parameters: {type: 'object'}}], maxOutputTokens: 512, parallelToolCalls: false, reasoningEffort: null}};
}
export function events(): ModelStreamEvent[] {return [{kind: 'started', responseId: 'summary-1', actualModel: request().binding.model},
  {kind: 'textDelta', text: 'progress with paper:v3#paragraph-4'}, {kind: 'usage', usage: {inputTokens: 500n, outputTokens: 30n}},
  {kind: 'completed', reason: 'stop', endTurn: null}];}
export interface StreamOwner {dropped: boolean}
/** Only the real provider-stream disposal path changes the original Drop observation. */
export class Stream implements ModelStream, AsyncDisposable {
  readonly #pending = Promise.withResolvers<void>();
  constructor(readonly events: ModelStreamEvent[], readonly blocked: boolean, readonly owner: StreamOwner) {}
  async next(signal?: AbortSignal): Promise<ModelStreamEvent | null> {if (this.blocked) await ownedWait(this.#pending.promise, signal); return this.events.shift() ?? null;}
  async [Symbol.asyncDispose](): Promise<void> {this.owner.dropped = true; this.#pending.resolve();}
}
export class Transport extends ModelTransport implements StreamOwner {
  readonly requests: ModelRequest[] = []; blocked = false; dropped = false; readonly started = Promise.withResolvers<void>();
  constructor(readonly events: ModelStreamEvent[]) {super();}
  capabilities(): ModelCapabilities {return capabilities();}
  async start(request: ModelRequest): Promise<ModelStream> {this.requests.push(structuredClone(request)); const stream = new Stream(structuredClone(this.events), this.blocked, this); this.started.resolve(); return stream;}
}
export const transport = (input: ModelStreamEvent[]) => new Transport(input);
