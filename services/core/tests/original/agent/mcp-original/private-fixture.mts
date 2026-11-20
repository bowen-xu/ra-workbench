// Rust child-module inspection stays test-local and retains the actual producers.
import assert from 'node:assert/strict';
import {AsyncMutex} from '../../../../src/storage/synchronization.mts';
import {PipeProcess} from '../../../../src/agent/process.mts';
import {Client as HttpClient} from '../../../../src/agent/mcp-http.mts';
import {StdioClient} from '../../../../src/agent/mcp-stdio.mts';
import {Client,McpTools} from '../../../../src/agent/mcp-tools.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

export function headers(client:HttpClient):Headers {
  const value:unknown=Reflect.get(client,'headers');assert.ok(value instanceof Headers);return value;
}
export function sessionId(client:HttpClient):string|null {
  const value:unknown=Reflect.get(client,'sessionId');assert.ok(value===null||typeof value==='string');return value;
}
export function processOwner(client:StdioClient):PipeProcess {
  const value:unknown=Reflect.get(client,'process');assert.ok(value instanceof PipeProcess);return value;
}
export async function acquireClient(tools:McpTools) {
  const mutex:unknown=Reflect.get(tools,'client');assert.ok(mutex instanceof AsyncMutex);
  const lease=await mutex.acquire();
  try{assert.ok(lease.value instanceof Client);return {value:lease.value,release:()=>lease.release()};}
  catch(cause){lease.release();throw cause;}
}
export function approved(tools:McpTools):Int32Array {
  const value:unknown=Reflect.get(tools,'approved');assert.ok(value instanceof Int32Array);return value;
}
export function nextRequest(tools:McpTools):BigUint64Array {
  const value:unknown=Reflect.get(tools,'nextRequest');assert.ok(value instanceof BigUint64Array);return value;
}
export function callRequest(tools:McpTools,params:JsonValue):Promise<unknown> {
  const method:unknown=Reflect.get(tools,'callRequest');assert.ok(typeof method==='function');
  const result:unknown=Reflect.apply(method,tools,[params]);assert.ok(result instanceof Promise);return result;
}
