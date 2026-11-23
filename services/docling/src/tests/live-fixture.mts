import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import assert from 'node:assert/strict';

export function object(value: unknown): Record<string, unknown> { assert.ok(value && typeof value === 'object' && !Array.isArray(value)); return value as Record<string, unknown>; }
export function array(value: unknown): unknown[] { assert.ok(Array.isArray(value)); return value; }
export function string(value: unknown): string { assert.equal(typeof value, 'string'); return value as string; }
export function number(value: unknown): number { assert.equal(typeof value, 'number'); return value as number; }
export async function startDaemon(idleMs: number, readinessMs = 90_000) {
  const models = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY, configuredBinary = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_BINARY;
  const binary = configuredBinary === undefined ? undefined : isAbsolute(configuredBinary) ? configuredBinary : resolve(process.cwd(), configuredBinary);
  assert.ok(models); assert.ok(binary); const root = await mkdtemp(join(tmpdir(), 'docling-real-model-'));
  const registry = join(root, 'registry.json'), tokenFile = join(root, 'token'), env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('DOCLING_') && !key.startsWith('ORT_')) env[key] = value;
  Object.assign(env, { DOCLING_RS_FP32: '1', DOCLING_RS_EP: 'cpu', DOCLING_RS_MODELS_DIR: models, DOCLING_RS_PDF_WORKERS: '2', RESEARCH_ASSISTANT_DOCLING_HEADLESS: '1' });
  const ocrMode = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_OCR_MODE;
  if (ocrMode !== undefined) env.DOCLING_RS_OCR_MODE = ocrMode;
  const renderer = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_RENDERER;
  if (renderer !== undefined) env.DOCLING_RS_RENDERER = renderer;
  for (const [key, file] of [['DOCLING_LAYOUT_ONNX', 'layout_heron.onnx'], ['DOCLING_OCR_DET_ONNX', 'ocr_det.onnx'], ['DOCLING_OCR_REC_ONNX', 'ocr_rec_v6.onnx'], ['DOCLING_OCR_DICT', 'ocr_rec_v6_dict.txt'],
    ['DOCLING_TABLEFORMER_ENCODER', 'tableformer/encoder.onnx'], ['DOCLING_TABLEFORMER_DECODER', 'tableformer/decoder.onnx'], ['DOCLING_TABLEFORMER_BBOX', 'tableformer/bbox.onnx']] as const) env[key] = join(models, file);
  const arguments_ = [binary, '--model-directory', models, '--registry-path', registry, '--token-path', tokenFile,
    '--default-port', '0', '--fallback-start-port', '1', '--fallback-end-port', '1', '--idle-shutdown-ms', String(idleMs)];
  const child = spawn(process.execPath, binary.endsWith('.mts') ? ['--experimental-transform-types', ...arguments_] : arguments_,
    { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4096); });
  const deadline = performance.now() + readinessMs;
  while (!await stat(registry).then(() => true, () => false)) {
    assert.ok(performance.now() < deadline, 'native startup timed out');
    assert.equal(child.exitCode, null, `native startup failed${stderr ? `: ${stderr}` : ''}`);
    await delay(100);
  }
  const record = object(JSON.parse(await readFile(registry, 'utf8')) as unknown), token = await readFile(tokenFile, 'utf8'), base = string(record.httpBaseUrl);
  return { root, registry, tokenFile, record, token, base, child,
    async close() { if (child.exitCode === null) { child.kill(); await new Promise<void>(resolve => child.once('exit', () => resolve())); } await rm(root, { recursive: true, force: true }); } };
}
export async function lease(record: Record<string, unknown>, token: string, clientId: string) {
  const socket = new WebSocket(string(record.websocketUrl), { headers: { 'X-Api-Key': token } });
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const granted = new Promise<Record<string, unknown>>((resolve, reject) => { socket.once('message', data => { try { resolve(object(JSON.parse(data.toString()) as unknown)); } catch (cause) { reject(cause); } }); });
  socket.send(JSON.stringify({ type: 'hello', protocolVersion: 2, clientId })); const grant = await granted;
  assert.equal(grant.serviceInstanceId, record.serviceInstanceId); const id = string(grant.leaseId);
  const timer = setInterval(() => socket.send(JSON.stringify({ type: 'heartbeat', leaseId: id })), 5000);
  return { id, socket, headers: { 'X-Api-Key': token, 'X-Docling-Lease-Id': id }, async close() {
    clearInterval(timer); if (socket.readyState === WebSocket.CLOSED) return;
    const closed = new Promise<void>(resolve => socket.once('close', () => resolve())); socket.send(JSON.stringify({ type: 'release' })); socket.close(); await closed;
  } };
}
/** Exact generated-PDF fixture from task_progress.rs; offsets count UTF-8 bytes. */
export function pdf(pages: number): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, index) => `${4 + index * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (let index = 0; index < pages; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
    const content = `BT /F1 16 Tf 50 700 Td (Synthetic page ${index + 1}) Tj 0 -40 Td (A generated document for parsing progress and cancellation.) Tj ET`;
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  }
  let out = '%PDF-1.4\n'; const offsets = [0];
  for (const [index, value] of objects.entries()) { offsets.push(Buffer.byteLength(out)); out += `${index + 1} 0 obj\n${value}\nendobj\n`; }
  const xref = Buffer.byteLength(out); out += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(out + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
