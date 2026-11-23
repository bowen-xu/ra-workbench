// Port of docling-daemon/src/service.rs. Models and document assembly remain daemon-owned.
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse, Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { Lifecycle } from "./lifecycle.mts";
import { TaskError } from "./conversion-tasks.mts";
import { PROTOCOL_VERSION, PARSER_REVISION, SERVICE_REVISION, SOURCE_ENGINE_VERSION, executionIdentity } from "./model-resources.mts";
import type { ModelManifest } from "./model-resources.mts";
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

export interface ConversionPipeline {
  convert(bytes: Uint8Array, signal: AbortSignal, progress: (done: number, total: number) => void): Promise<{
    document: JsonValue; timedOut: boolean;
  }>;
}
export interface ServiceState {
  token: string;
  instance: string;
  model: ModelManifest;
  lifecycle: Lifecycle;
  pipeline: ConversionPipeline;
}

function json(response: ServerResponse, status: number, body?: JsonValue): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(body === undefined ? undefined : encodeJsonValue(body));
}
function authorized(state: ServiceState, request: IncomingMessage): boolean {
  const candidate = request.headers["x-api-key"];
  return typeof candidate === "string" && Buffer.byteLength(candidate) === Buffer.byteLength(state.token) &&
    timingSafeEqual(Buffer.from(candidate), Buffer.from(state.token));
}
export function serviceSnapshot(state: ServiceState): Record<string, JsonValue> {
  const snapshot = state.lifecycle.snapshot();
  return { schemaVersion: 1n, protocolVersion: BigInt(PROTOCOL_VERSION), serviceInstanceId: state.instance,
    serviceRevision: BigInt(SERVICE_REVISION), engineVersion: SOURCE_ENGINE_VERSION,
    modelIdentity: executionIdentity(state.model), precision: "fp32", ...snapshot,
    activeClientCount: BigInt(snapshot.activeClientCount), activeRequestCount: BigInt(snapshot.activeRequestCount) };
}
function owner(state: ServiceState, request: IncomingMessage): string {
  if (!authorized(state, request)) throw new TaskError(401);
  const value = request.headers["x-docling-lease-id"];
  if (typeof value !== "string" || !state.lifecycle.valid(value)) throw new TaskError(401);
  return value;
}
function uuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
async function body(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > 256 * 1024 * 1024) throw new TaskError(413);
    chunks.push(bytes);
  }
  try { return decodeJsonValue(Buffer.concat(chunks)); }
  catch (cause) { throw new TaskError(400); }
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function validBase64(value: string): boolean {
  if (value.length % 4 !== 0) return false;
  let padding = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 61) {
      if (++padding > 2 || index < value.length - 2) return false;
      continue;
    }
    if (padding !== 0 || !(code >= 0x30 && code <= 0x39 || code >= 0x41 && code <= 0x5a || code >= 0x61 && code <= 0x7a || code === 0x2b || code === 0x2f)) return false;
  }
  return true;
}

/** The original one-slot semaphore, with cancellable queue admission. */
class InferenceSlot {
  #held = false;
  readonly #queue: Array<{ signal: AbortSignal; grant: (release: () => void) => void; reject: (cause: Error) => void; abort(): void }> = [];
  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(new TaskError(410));
    if (!this.#held) { this.#held = true; return Promise.resolve(() => this.#release()); }
    return new Promise((grant, reject) => {
      const item = { signal, grant, reject, abort: () => {
        const index = this.#queue.indexOf(item);
        if (index !== -1) this.#queue.splice(index, 1);
        reject(new TaskError(410));
      } };
      this.#queue.push(item);
      signal.addEventListener("abort", item.abort, { once: true });
    });
  }
  #release(): void {
    const item = this.#queue.shift();
    if (!item) { this.#held = false; return; }
    item.signal.removeEventListener("abort", item.abort);
    item.grant(() => this.#release());
  }
}

export function createDoclingServer(state: ServiceState): { server: Server; close(): Promise<void> } {
  const slot = new InferenceSlot();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const server = createServer((request, response) => {
    void route(request, response).catch((cause: unknown) => {
      if (!response.headersSent) json(response, cause instanceof TaskError ? cause.status : 500, { error: "unavailable" });
      else response.destroy(cause instanceof Error ? cause : undefined);
    });
  });
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/local-service/v1/lease" || !authorized(state, request)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return;
    }
    sockets.handleUpgrade(request, socket, head, (websocket) => leaseLoop(websocket));
  });
  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!authorized(state, request)) { json(response, 401, { error: "unauthorized" }); return; }
    const path = request.url ?? "";
    if (path === "/local-service/v1/status" && request.method === "GET") { json(response, 200, serviceSnapshot(state)); return; }
    if (path === "/local-service/v1/shutdown" && request.method === "POST") {
      json(response, 202, { state: "draining", operationId: state.lifecycle.beginShutdown() }); return;
    }
    if (path === "/local-service/v1/shutdown-idle" && request.method === "POST") {
      json(response, state.lifecycle.shutdownIdle() ? 200 : 409); return;
    }
    const taskPath = /^\/local-service\/v1\/conversions\/([^/]+)$/.exec(path);
    if (taskPath && (request.method === "GET" || request.method === "DELETE")) {
      const id = taskPath[1];
      if (!uuid(id)) throw new TaskError(400);
      const progress = state.lifecycle.tasks.owned(id, owner(state, request), request.method === "DELETE").snapshot();
      json(response, 200, {...progress, completedPages: BigInt(progress.completedPages), totalPages: BigInt(progress.totalPages)}); return;
    }
    if (path !== "/v1/convert/source" || request.method !== "POST") { json(response, 404); return; }
    const payload = record(await body(request));
    const lease = request.headers["x-docling-lease-id"];
    const requested = request.headers["x-docling-request-id"];
    const requestId = uuid(requested) ? requested : randomUUID();
    const admission = state.lifecycle.admit(requestId, typeof lease === "string" ? lease : "");
    let release: (() => void) | undefined;
    try {
      release = await slot.acquire(admission.task.controller.signal);
      admission.task.controller.signal.throwIfAborted();
      if (!Array.isArray(payload.sources) || payload.sources.length !== 1) throw new Error("one PDF source required");
      const source = record(payload.sources[0]);
      if (source.kind !== "file" || typeof source.base64_string !== "string") throw new Error("only PDF byte input supported");
      if (!validBase64(source.base64_string)) throw new Error("invalid bytes");
      const bytes = Buffer.from(source.base64_string, "base64");
      if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("PDF input required");
      const start = performance.now();
      admission.task.stage("parsing");
      const outcome = await state.pipeline.convert(bytes, admission.task.controller.signal,
        (done, total) => admission.task.pages(done, total));
      admission.task.controller.signal.throwIfAborted();
      admission.task.stage("exporting");
      json(response, 200, { status: outcome.timedOut ? "partial_success" : "success",
        document: { json_content: outcome.document }, errors: [], processing_time: (performance.now() - start) / 1000,
        runtime: { engine: "docling-rs", engineVersion: SOURCE_ENGINE_VERSION, precision: "fp32",
          modelVersion: state.model.version, parserRevision: BigInt(PARSER_REVISION), identity: executionIdentity(state.model) } });
    } catch (cause) {
      if (admission.task.controller.signal.aborted || cause instanceof TaskError && cause.status === 410) json(response, 410, { error: "cancelled" });
      else json(response, 422, { error: "PDF conversion failed" });
    } finally { release?.(); admission.release(); }
  }
  function leaseLoop(socket: WebSocket): void {
    let leaseId: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const arm = (milliseconds: number) => { clearTimeout(timer); timer = setTimeout(() => socket.close(), milliseconds); };
    const stop = () => socket.close();
    arm(5_000);
    state.lifecycle.control.signal.addEventListener("abort", stop, { once: true });
    socket.on("message", (data, binary) => {
      if (binary) return;
      let message: Record<string, unknown>;
      try {
        const bytes = Buffer.isBuffer(data) ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : Buffer.concat(data);
        message = record(decodeJsonValue(bytes));
      }
      catch { socket.close(); return; }
      if (!leaseId) {
        if (message.type !== "hello" || message.protocolVersion !== BigInt(PROTOCOL_VERSION) || typeof message.clientId !== "string" ||
            Buffer.byteLength(message.clientId) === 0 || Buffer.byteLength(message.clientId) >= 200) { socket.close(); return; }
        try { leaseId = state.lifecycle.grant(message.clientId); } catch { socket.close(); return; }
        socket.send(encodeJsonValue({ type: "lease", leaseId, serviceInstanceId: state.instance,
          heartbeatIntervalMs: 10_000n, leaseTimeoutMs: 30_000n, activeClientCount: BigInt(state.lifecycle.counts().activeClientCount), activeRequestCount: 0n }), {binary: false});
      } else {
        if (message.type !== "heartbeat" || message.leaseId !== leaseId || !state.lifecycle.heartbeat(leaseId)) { socket.close(); return; }
        socket.send(encodeJsonValue({ ...serviceSnapshot(state), type: "heartbeatAck", leaseId }), {binary: false});
      }
      arm(30_000);
    });
    socket.on("error", () => socket.close());
    socket.on("close", () => { clearTimeout(timer); state.lifecycle.control.signal.removeEventListener("abort", stop); if (leaseId) state.lifecycle.release(leaseId); });
  }
  return { server, close: async () => {
    for (const socket of sockets.clients) socket.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
  } };
}
