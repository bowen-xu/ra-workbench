/** Original process_reader/tests.rs bridge and real oneshot boundary. */
import assert from 'node:assert/strict';
import {CodexAppServerManager, Broadcast} from '../../../../src/ai/codex-app-server.mts';
import type {PendingSender} from '../../../../src/ai/codex-app-server/pending-request.mts';
import type {AiError} from '../../../../src/ai/error.mts';
import {setTimeout as delay} from 'node:timers/promises';
export function bridge(generation: string): CodexAppServerManager {
  // Empty paths are intentional and never used to start a real sidecar or read
  // a profile. Tests invoke the already-started request/reader boundary only.
  const manager = new CodexAppServerManager('', '', '', '');
  manager.process.generation = generation; manager.process.initialized = true;
  // Original same-module cfg(test) field replacement; retain the actual manager.
  assert.ok(Reflect.set(manager, 'notifications', new Broadcast<unknown>(8)));
  return manager;
}
/** Original same-module request access on the actual manager and pending map. */
export function requestStarted(manager: CodexAppServerManager, method: string, params: unknown, timeout: number, signal?: AbortSignal): Promise<unknown> {
  const methodValue: unknown = Reflect.get(manager, 'requestStarted'); assert.ok(typeof methodValue === 'function');
  const result: unknown = Reflect.apply(methodValue, manager, [method, params, timeout, signal]);
  assert.ok(result instanceof Promise); return result;
}
export function channel() {
  const {promise, resolve, reject} = Promise.withResolvers<unknown>();
  let state: 'Empty' | 'Value' | 'Error' = 'Empty';
  // Keep the real rejected Promise observed while the original test first
  // inspects the same sender/receiver and later awaits the original result.
  const outcome = promise.then(value => ({ok: true as const, value}), error => ({ok: false as const, error}));
  const sender: PendingSender = {
    resolve(value) {state = 'Value'; resolve(value);},
    reject(error) {state = 'Error'; reject(error);},
  };
  return {sender, promise, outcome, tryRecv: () => state};
}
export async function timeout<Value>(milliseconds: number, pending: Promise<Value>): Promise<Value> {
  const controller = new AbortController();
  try {return await Promise.race([pending, delay(milliseconds, undefined, {signal: controller.signal}).then(() => {throw new Error(`original deadline ${milliseconds}ms expired`);})]);}
  finally {controller.abort();}
}
export function errorIs(error: unknown, kind: string): boolean {
  return error !== null && typeof error === 'object' && 'kind' in error && error.kind === kind;
}
export function assertTemporary(result: Awaited<ReturnType<typeof channel>['outcome']>): void {
  assert.equal(result.ok, false); if (result.ok) assert.fail('original request must fail');
  assert.ok(errorIs(result.error, 'TemporaryUnavailable'));
}
