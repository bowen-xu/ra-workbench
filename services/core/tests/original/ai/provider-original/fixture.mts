/** Complete original provider/tests.rs request and frozen-fixture helpers. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import type {GenerationRequest, GenerationResponseFormat} from '../../../../src/ai/provider/model.mts';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

export function json(value: JsonValue): string {return new TextDecoder().decode(encodeCanonicalJsonValue(value));}
export function object(value: JsonValue | undefined): Readonly<Record<string, JsonValue>> {assert.ok(value !== undefined && isJsonObject(value)); return value;}
export async function assertFrozenFixture(kind: string, content: string): Promise<void> {
  const path = new URL(`../../../../../../tests/fixtures/provider-output-v1/${kind}.json`, import.meta.url);
  const expected = decodeJsonValue(await readFile(path));
  assert.deepEqual(decodeJsonValue(Buffer.from(content)), expected);
}
export function request(format: GenerationResponseFormat): GenerationRequest {
  return {modelId: 'fixture-v1', messages: [{role: 'system', content: 'Return JSON only.'}, {role: 'user', content: 'Synthetic provider fixture'}],
    maxOutputTokens: 100, thinkingMode: 'disabled', responseFormat: format, timeoutMs: 1000n};
}
export function suggestionRequest(kind: string): GenerationRequest {
  return {modelId: 'fixture-v1', messages: [{role: 'user', content: json({task: kind})}], maxOutputTokens: 1000,
    thinkingMode: 'disabled', responseFormat: 'jsonObject', timeoutMs: 1000n};
}
export function researchRequest(kind: string): GenerationRequest {
  const evidence = [{citationKey: 'ev-source-1', quoteExact: 'Doe (2024). Grounded systems.'},
    {citationKey: 'ev-source-2', quoteExact: 'Roe (2025). Evidence systems.'}];
  return {modelId: 'fixture-v1', messages: [{role: 'user', content: json({task: kind, viewKind: 'taxonomy', title: 'Grounded systems', scopeNote: 'Selected evidence only.', evidence})}],
    maxOutputTokens: 1000, thinkingMode: 'disabled', responseFormat: 'jsonObject', timeoutMs: 1000n};
}

/** Original test-owned mpsc endpoints backed by actual Promise settlement. */
export function channel<Value>() {
  const {promise, resolve, reject} = Promise.withResolvers<Value>();
  let state: 'Empty' | 'Value' | 'Error' = 'Empty';
  return {promise, tryRecv: () => state, send(value: Value) {state = 'Value'; resolve(value);}, fail(error: unknown) {state = 'Error'; reject(error);}};
}
export async function timeout<Value>(milliseconds: number, pending: Promise<Value>): Promise<Value> {
  const owner = new AbortController();
  try {return await Promise.race([pending, delay(milliseconds, undefined, {signal: owner.signal}).then(() => {throw new Error(`original channel timeout ${milliseconds}ms`);})]);}
  finally {owner.abort();}
}
