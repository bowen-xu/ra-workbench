/** Original live.rs/task_progress.rs process, websocket and PDF helper bodies. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import {request as httpRequest} from 'node:http';
import WebSocket from 'ws';
import {decodeJsonValue, encodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

export function object(value: JsonValue | undefined): Readonly<Record<string, JsonValue>> {assert.ok(isJsonObject(value)); return value;}
export function array(value: JsonValue | undefined): readonly JsonValue[] {assert.ok(Array.isArray(value)); return value;}
export function text(value: JsonValue | undefined): string {assert.equal(typeof value, 'string'); if (typeof value !== 'string') assert.fail('expected string'); return value;}
export function unsigned(value: JsonValue | undefined): bigint {assert.ok(typeof value === 'bigint' && value >= 0n && value <= 18446744073709551615n); return value;}
export async function responseJson(response: Response) {return object(decodeJsonValue(new Uint8Array(await response.arrayBuffer())));}

/** Original reqwest ClientBuilder.no_proxy(): use an actual direct socket,
 * independent of the development shell's proxy environment/global dispatcher. */
export async function directRequest(url: string, options: {method?: string; headers?: Readonly<Record<string, string>>; body?: string} = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, {method: options.method ?? 'GET', headers: options.headers, agent: false, signal: AbortSignal.timeout(180_000)}, response => {
      const chunks: Buffer[] = [];
      response.on('data', (bytes: Buffer) => chunks.push(bytes));
      response.once('error', reject);
      response.once('end', () => {
        const headers = new Headers();
        for (const [key, values] of Object.entries(response.headers)) {
          if (Array.isArray(values)) for (const value of values) headers.append(key, value);
          else if (values !== undefined) headers.append(key, values);
        }
        resolve(new Response(chunks.length === 0 ? null : Buffer.concat(chunks), {status: response.statusCode, headers}));
      });
    });
    request.once('error', reject); request.end(options.body);
  });
}

export async function startDaemon(options: {idleMs: number; readinessMs: number; fallbackPort: 0 | 1; checkChildExit: boolean}) {
  const models = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY; assert.ok(models);
  const root = await mkdtemp(join(tmpdir(), 'docling-original-live-'));
  const registry = join(root, 'registry.json'), tokenFile = join(root, 'token');
  const binary = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_BINARY ?? fileURLToPath(new URL('../../../src/main.mts', import.meta.url));
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('DOCLING_') && !key.startsWith('ORT_')) env[key] = value;
  Object.assign(env, {DOCLING_RS_FP32: '1', DOCLING_RS_EP: 'cpu', DOCLING_RS_MODELS_DIR: models,
    DOCLING_RS_PDF_WORKERS: '2', RESEARCH_ASSISTANT_DOCLING_HEADLESS: '1'});
  const ocrMode = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_OCR_MODE;
  if (ocrMode !== undefined) env.DOCLING_RS_OCR_MODE = ocrMode;
  const renderer = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_RENDERER;
  if (renderer !== undefined) env.DOCLING_RS_RENDERER = renderer;
  for (const [key, filename] of [
    ['DOCLING_LAYOUT_ONNX', 'layout_heron.onnx'], ['DOCLING_OCR_DET_ONNX', 'ocr_det.onnx'], ['DOCLING_OCR_REC_ONNX', 'ocr_rec_v6.onnx'], ['DOCLING_OCR_DICT', 'ocr_rec_v6_dict.txt'],
    ['DOCLING_TABLEFORMER_ENCODER', 'tableformer/encoder.onnx'], ['DOCLING_TABLEFORMER_DECODER', 'tableformer/decoder.onnx'], ['DOCLING_TABLEFORMER_BBOX', 'tableformer/bbox.onnx'],
  ] as const) env[key] = join(models, filename);
  // Runtime cutover invokes the same migrated daemon entry with Node. The
  // original OwnedChild still owns kill AND wait, including startup failure.
  const child = spawn(process.execPath, [...(binary.endsWith('.mts') ? ['--experimental-transform-types'] : []), binary,
    '--model-directory', models, '--registry-path', registry, '--token-path', tokenFile,
    '--default-port', '0', '--fallback-start-port', String(options.fallbackPort), '--fallback-end-port', String(options.fallbackPort),
    '--idle-shutdown-ms', String(options.idleMs)], {cwd: root, env, stdio: ['ignore', 'ignore', 'pipe']});
  let diagnostic = '';
  child.stderr?.on('data', (bytes: Buffer) => {diagnostic = (diagnostic + bytes.toString('utf8')).slice(-4000);});
  await once(child, 'spawn');
  async function close(): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill(); await exited;
    }
    await rm(root, {recursive: true, force: true});
  }
  try {
    const deadline = performance.now() + options.readinessMs;
    while (!await stat(registry).then(() => true, error => {if (error.code === 'ENOENT') return false; throw error;})) {
      assert.ok(performance.now() < deadline, options.checkChildExit ? 'native startup timed out' : 'readiness timeout');
      if (options.checkChildExit) assert.ok(child.exitCode === null && child.signalCode === null,
        `native startup failed${diagnostic.length === 0 ? '' : `: ${diagnostic}`}`);
      await delay(100);
    }
    const record = object(decodeJsonValue(await readFile(registry)));
    const token = await readFile(tokenFile, 'utf8');
    return {root, registry, tokenFile, record, token, base: text(record.httpBaseUrl), child, close};
  } catch (error) {await close(); throw error;}
}

export async function lease(record: Readonly<Record<string, JsonValue>>, token: string, clientId: string) {
  const socket = new WebSocket(text(record.websocketUrl), {headers: {'X-Api-Key': token}});
  await once(socket, 'open');
  const messages: Uint8Array[] = [], waiters: Array<{resolve(value: Uint8Array | null): void; reject(error: unknown): void}> = [];
  let failure: unknown;
  let closed = false;
  socket.on('message', data => {
    const value = Buffer.isBuffer(data) ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : Buffer.concat(data);
    const waiter = waiters.shift(); if (waiter === undefined) messages.push(value); else waiter.resolve(value);
  });
  socket.on('error', error => {failure = error; for (const waiter of waiters.splice(0)) waiter.reject(error);});
  socket.on('close', () => {closed = true; for (const waiter of waiters.splice(0)) waiter.resolve(null);});
  async function next(): Promise<Uint8Array | null> {
    if (failure !== undefined) throw failure;
    if (messages.length > 0) {const value = messages.shift(); assert.notEqual(value, undefined); return value;}
    if (closed) return null;
    return new Promise((resolve, reject) => waiters.push({resolve, reject}));
  }
  function send(value: JsonValue): Promise<void> {
    return new Promise((resolve, reject) => socket.send(Buffer.from(encodeJsonValue(value)), {binary: false}, error => error ? reject(error) : resolve()));
  }
  await send({type: 'hello', protocolVersion: 2n, clientId});
  const grantBytes = await next(); assert.notEqual(grantBytes, null);
  const granted = object(decodeJsonValue(grantBytes));
  assert.equal(granted.serviceInstanceId, record.serviceInstanceId);
  const id = text(granted.leaseId);
  let heartbeatOwner: {stop(): Promise<void>} | undefined;
  function startHeartbeats(): {stop(): Promise<void>} {
    const stop = new AbortController();
    const work = (async () => {
      while (!stop.signal.aborted) {
        try {await delay(5000, undefined, {signal: stop.signal});}
        catch (error) {if (stop.signal.aborted) break; throw error;}
        if (stop.signal.aborted) break;
        await send({type: 'heartbeat', leaseId: id});
        // Original socket.next().await after EACH heartbeat is retained;
        // a fire-and-forget timer is not the original heartbeat owner.
        await next();
      }
      try {await send({type: 'release'});} catch {}
      if (socket.readyState !== WebSocket.CLOSED) {const closed = once(socket, 'close'); socket.close(); await closed;}
    })();
    heartbeatOwner = {async stop() {stop.abort(); await work;}};
    return heartbeatOwner;
  }
  async function close(): Promise<void> {
    if (heartbeatOwner !== undefined) {await heartbeatOwner.stop(); return;}
    if (socket.readyState !== WebSocket.CLOSED) {const closed = once(socket, 'close'); socket.close(); await closed;}
  }
  return {socket, id, headers: {'X-Api-Key': token, 'X-Docling-Lease-Id': id}, startHeartbeats, close};
}

/** Exact original task_progress.rs generated-PDF body, UTF-8 byte offsets. */
export function pdf(pages: number): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({length: pages}, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (let n = 0; n < pages; n++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + n * 2} 0 R >>`);
    const content = `BT /F1 16 Tf 50 700 Td (Synthetic page ${n + 1}) Tj 0 -40 Td (A generated document for parsing progress and cancellation.) Tj ET`;
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  }
  let out = '%PDF-1.4\n'; const offsets = [0];
  for (const [i, object] of objects.entries()) {offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${object}\nendobj\n`;}
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}
