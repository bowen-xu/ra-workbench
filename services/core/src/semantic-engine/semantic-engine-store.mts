/** Original Core session and response checks, with self-owned C ABI retired for Node-API. */
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { SEMANTIC_ENGINE_ABI_VERSION } from '@research-assistant/semantic-engine-api';
import type { EngineRequest, EngineResponse, OpenRequest, SemanticNamespace, SemanticVectorRow } from '@research-assistant/semantic-engine-api';
import { decodeEngineEnvelope, encodeEngineRequest, encodeOpenRequest } from '@research-assistant/workbench-backend-sdk/semantic-engine';
import { VectorError } from './error.mts';
import type { SemanticVectorStore } from './model.mts';
import type { EngineHandle, EngineReply } from './runtime/node-api.mts';
type EngineModule = typeof import('./runtime/node-api.mts');

class EngineSession {
  private closing = false;
  private closeTask: Promise<void> | null = null;
  private readonly active = new Set<Promise<unknown>>();
  private constructor(private readonly handle: EngineHandle, private readonly engine: EngineModule) {}
  static async open(request: OpenRequest): Promise<EngineSession> {
    const engine = await loadLibrary();
    let bytes: Uint8Array;
    try { bytes = encodeOpenRequest(request); }
    catch (cause) { throw new VectorError('EngineProtocol', String(cause), { cause }); }
    const result = await engine.open(bytes);
    try {
      const response = decodeOutput(result);
      if (response.result !== 'opened' || result.handle === null) throw unexpectedResponse();
      return new EngineSession(result.handle, engine);
    } catch (cause) { if (result.handle) engine.close(result.handle); throw cause; }
  }
  async call(request: EngineRequest): Promise<EngineResponse> {
    if (this.closing) throw new VectorError('WorkerUnavailable');
    let bytes: Uint8Array;
    try { bytes = encodeEngineRequest(request); }
    catch (cause) { throw new VectorError('EngineProtocol', String(cause), { cause }); }
    const pending = this.engine.call(this.handle, bytes); this.active.add(pending);
    try { return decodeOutput(await pending); }
    finally { this.active.delete(pending); }
  }
  close(): Promise<void> {
    if (this.closeTask) return this.closeTask; this.closing = true;
    // A request held an Arc to the old session; its Node counterpart owns this
    // completion before releasing the store or native table.
    this.closeTask = Promise.allSettled([...this.active]).then(() => this.engine.close(this.handle));
    return this.closeTask;
  }
}
export class SemanticEngineVectorStore implements SemanticVectorStore {
  private constructor(private readonly session: EngineSession) {}
  static async open(databasePath: string, namespace: SemanticNamespace, dimension: bigint): Promise<SemanticEngineVectorStore> {
    return new SemanticEngineVectorStore(await EngineSession.open({ schema_version: SEMANTIC_ENGINE_ABI_VERSION, database_path: databasePath, namespace, dimension }));
  }
  async ensureReady(): Promise<bigint> { const response = await this.session.call({ operation: 'ensure_ready' }); if (response.result !== 'ready') throw unexpectedResponse(); return response.value; }
  async upsert(row: SemanticVectorRow) { const response = await this.session.call({ operation: 'upsert', row: structuredClone(row) }); if (response.result !== 'upserted') throw unexpectedResponse(); return response.value; }
  async contains(rowId: string, inputSha256: string): Promise<boolean> {
    const response = await this.session.call({ operation: 'contains', row_id: rowId, input_sha256: inputSha256 }); if (response.result !== 'contains') throw unexpectedResponse(); return response.value;
  }
  async listMetadata() { const response = await this.session.call({ operation: 'list_metadata' }); if (response.result !== 'metadata') throw unexpectedResponse(); return response.value; }
  async search(query: readonly number[], limit: bigint) {
    const response = await this.session.call({ operation: 'search', query: [...query], limit }); if (response.result !== 'search_hits') throw unexpectedResponse(); return response.value;
  }
  async delete(rowId: string): Promise<bigint> { const response = await this.session.call({ operation: 'delete', row_id: rowId }); if (response.result !== 'deleted') throw unexpectedResponse(); return response.value; }
  close(): Promise<void> { return this.session.close(); }
}
const loadedLibraries = new Map<string, Promise<EngineModule>>();

/** Fast startup presence check: verifies the bundled `@lancedb/lancedb` entry
 * resolves and is readable without blocking the startup event loop by
 * synchronously loading native `.node` / Apache Arrow modules before first use. */
export async function validateRequiredEngine(context: string | URL = import.meta.url): Promise<void> {
  const modulePath = requiredEngineModulePath(context);
  try { await access(modulePath, constants.R_OK); }
  catch (cause) { throw new VectorError('EngineLoad', 'native Node SDK module is missing', { cause }); }
}
/** Schedules a cancellable post-startup idle load of the semantic engine so
 * broken native binaries are still diagnosed without delaying startup. */
export function scheduleEngineIdleWarmup(report?: (message: string) => void, delayMs = 3_000): AsyncDisposable {
  let active = true;
  let pending: Promise<void> | undefined;
  const timer = setTimeout(() => {
    if (!active) return;
    pending = loadLibrary().then(() => undefined, cause => {
      if (!active) return;
      report?.(`语义检索引擎预加载失败：${cause instanceof Error ? cause.message : String(cause)}`);
    });
  }, delayMs);
  timer.unref?.();
  return {
    async [Symbol.asyncDispose](): Promise<void> {
      active = false;
      clearTimeout(timer);
      await pending;
    },
  };
}
/** Node resolves the selected official package beside the owning service artifact. */
export function requiredEngineModulePath(context: string | URL = import.meta.url): string {
  try { return createRequire(context).resolve('@lancedb/lancedb'); }
  catch (cause) { throw new VectorError('EngineLoad', 'native Node SDK module is missing', { cause }); }
}
export function loadLibrary(modulePath = requiredEngineModulePath()): Promise<EngineModule> {
  const existing = loadedLibraries.get(modulePath);
  if (existing !== undefined) return existing;
  const loading = (async () => {
    try {
      const native: unknown = await import(pathToFileURL(modulePath).href);
      if (!native || typeof native !== 'object' || !('connect' in native) || typeof native.connect !== 'function') throw new Error('required semantic engine export is missing');
      const engine = await import('./runtime/node-api.mts');
      if (engine.abiVersion() !== SEMANTIC_ENGINE_ABI_VERSION) throw new VectorError('EngineAbiMismatch');
      return engine;
    } catch (cause) {
      loadedLibraries.delete(modulePath);
      if (cause instanceof VectorError) throw cause;
      throw new VectorError('EngineLoad', 'native Node SDK module could not load', { cause });
    }
  })();
  loadedLibraries.set(modulePath, loading);
  return loading;
}
function decodeOutput(reply: EngineReply): EngineResponse {
  if (!(reply.output instanceof Uint8Array) || !reply.output.length) throw new VectorError('EngineProtocol', 'engine returned an invalid buffer');
  let envelope;
  try { envelope = decodeEngineEnvelope(reply.output); }
  catch (cause) { throw new VectorError('EngineProtocol', String(cause), { cause }); }
  if (reply.status === 0 && envelope.status === 'ok') return envelope.payload;
  if (envelope.status === 'error') throw new VectorError('EngineOperation', envelope.payload.code);
  throw new VectorError('EngineProtocol', 'engine status and response disagree');
}
function unexpectedResponse(): VectorError { return new VectorError('EngineProtocol', 'engine returned an unexpected response'); }
