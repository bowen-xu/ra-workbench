/** Original finite Node-API operation boundary, now asynchronous TypeScript over Node-API. */
import { SEMANTIC_ENGINE_ABI_VERSION } from '@research-assistant/semantic-engine-api';
import type { EngineEnvelope, EngineRequest, EngineResponse } from '@research-assistant/semantic-engine-api';
import { decodeEngineRequest, decodeOpenRequest, encodeEngineEnvelope } from '@research-assistant/workbench-backend-sdk/semantic-engine';
import { EngineError } from './error.mts';
import { LanceDbStore } from './store.mts';

export interface EngineReply { status: number; output: Uint8Array }
export interface EngineOpenReply extends EngineReply { handle: EngineHandle | null }
/** Caller owns this handle until one close, just as the original EngineHandle Box. */
export class EngineHandle {
  private store: LanceDbStore | null;
  constructor(store: LanceDbStore) { this.store = store; }
  requireStore(): LanceDbStore { if (!this.store) throw new EngineError('InvalidInput', 'semantic engine handle is null'); return this.store; }
  close(): void { const store = this.store; this.store = null; store?.close(); }
}
export function abiVersion(): number { return SEMANTIC_ENGINE_ABI_VERSION; }
export async function open(requestBytes: Uint8Array): Promise<EngineOpenReply> {
  let handle: EngineHandle | null = null;
  const response = await boundary(async () => {
    const request = decodeJson(requestBytes, decodeOpenRequest);
    if (request.schema_version !== SEMANTIC_ENGINE_ABI_VERSION) throw new EngineError('IncompatibleRequest');
    handle = new EngineHandle(await LanceDbStore.open(request.database_path, request.namespace, request.dimension));
    return { result: 'opened' };
  });
  return { ...response, handle };
}
export function call(handle: EngineHandle | null, requestBytes: Uint8Array): Promise<EngineReply> {
  return boundary(async () => {
    if (handle === null) throw new EngineError('InvalidInput', 'semantic engine handle is null');
    return execute(handle.requireStore(), decodeJson(requestBytes, decodeEngineRequest));
  });
}
export function close(handle: EngineHandle | null): void { handle?.close(); }
async function execute(store: LanceDbStore, request: EngineRequest): Promise<EngineResponse> {
  switch (request.operation) {
    case 'ensure_ready': return { result: 'ready', value: await store.ensureReady() };
    case 'upsert': return { result: 'upserted', value: await store.upsert(request.row) };
    case 'contains': return { result: 'contains', value: await store.contains(request.row_id, request.input_sha256) };
    case 'list_metadata': return { result: 'metadata', value: await store.listMetadata() };
    case 'search': return { result: 'search_hits', value: await store.search(request.query, request.limit) };
    case 'delete': return { result: 'deleted', value: await store.delete(request.row_id) };
  }
}
async function boundary(operation: () => Promise<EngineResponse>): Promise<EngineReply> {
  let status: number, envelope: EngineEnvelope;
  try { envelope = { status: 'ok', payload: await operation() }; status = 0; }
  catch (cause) {
    status = 1;
    envelope = { status: 'error', payload: cause instanceof EngineError ? cause.response()
      : { code: 'panic', message: 'semantic engine trapped an internal panic' } };
  }
  try { return { status, output: encodeEngineEnvelope(envelope) }; }
  catch { return { status, output: new Uint8Array() }; } // Original empty buffer becomes a hard protocol error at the caller.
}
function decodeJson<Value>(bytes: Uint8Array, decode: (bytes: Uint8Array) => Value): Value {
  if (!bytes.length || bytes.length > 128 * 1024 * 1024) throw new EngineError('InvalidInput', 'JSON request buffer is invalid');
  try { return decode(bytes); }
  catch (cause) { throw new EngineError('Json', '', { cause }); }
}
