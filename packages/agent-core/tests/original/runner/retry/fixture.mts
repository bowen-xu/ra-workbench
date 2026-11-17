// Original tests/runner/retry.rs shared scripted provider fixture, c54f796.
import assert from 'node:assert/strict';
import {ModelError, ModelTransport, type ModelRequest, type ModelStream, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {begin, call} from '../fixture.mts';
export type Step = {readonly kind: 'startError'; readonly error: ModelError} | {readonly kind: 'stream'; readonly events: readonly (ModelStreamEvent | ModelError)[]};
export function response(events: readonly ModelStreamEvent[]): Step {return {kind: 'stream', events};}
export function failure(error: ModelError, inStream: boolean): Step {return inStream ? {kind: 'stream', events: [begin(), error]} : {kind: 'startError', error};}
export class ErrorStream implements ModelStream, AsyncDisposable {
  #disposed = false;
  constructor(readonly events: (ModelStreamEvent | ModelError)[], readonly owner: {drops: bigint}) {}
  async next(): Promise<ModelStreamEvent | null> {const value = this.events.shift(); if (value instanceof ModelError) throw value; return value ?? null;}
  async [Symbol.asyncDispose](): Promise<void> {if (this.#disposed) return; this.#disposed = true; this.owner.drops++; this.events.length = 0;}
}
export class Script extends ModelTransport {
  readonly requests: ModelRequest[] = []; drops = 0n;
  constructor(readonly steps: Step[]) {super();}
  capabilities() {return {vision: true, tools: true, parallelTools: false, reasoningEfforts: []};}
  async start(request: ModelRequest): Promise<ModelStream> {
    this.requests.push(structuredClone(request)); const step = this.steps.shift(); if (step === undefined) throw new Error('unexpected sampling');
    if (step.kind === 'startError') throw step.error; return new ErrorStream([...step.events], this);
  }
}
export function script(steps: Step[]): Script {return new Script(steps);}
export function toolStep(index: number): Step {return response([begin(), ...call(`call-${index}`, '{}'), {kind: 'completed', reason: 'toolCalls', endTurn: null}]);}
export function sameInput(left: ModelRequest | undefined, right: ModelRequest | undefined): void {
  assert.notEqual(left, undefined); assert.notEqual(right, undefined); if (left === undefined || right === undefined) throw new Error('request');
  assert.deepEqual(left.messages, right.messages); assert.deepEqual(left.tools, right.tools); assert.deepEqual(left.model, right.model);
  assert.equal(left.maxOutputTokens, right.maxOutputTokens); assert.equal(left.parallelToolCalls, right.parallelToolCalls); assert.equal(left.reasoningEffort, right.reasoningEffort); assert.notEqual(left.requestId, right.requestId);
}
