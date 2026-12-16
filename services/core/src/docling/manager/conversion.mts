import { readFile } from 'node:fs/promises';
import { Agent, fetch as undiciFetch } from 'undici';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import { DoclingError } from '../error.mts';
import type { DoclingServiceManager, RunningDoclingService } from '../manager.mts';
import type { JsonValue } from '../model.mts';
import { LEASE_HEADER } from '../protocol.mts';
import type { ParseControl, ParseProgress } from '../task-control.mts';
import {ParseProgressSerde} from '../task-control.mts';
import { forResponse } from './conversion/wait.mts';

async function cancel(service: RunningDoclingService, id: string): Promise<void> {
  try {
    const response = await fetch(`${service.baseUrl}/local-service/v1/conversions/${id}`, {
      method: 'DELETE', headers: { 'X-Api-Key': service.token, [LEASE_HEADER]: service.leaseId }, signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new DoclingError('Request', `HTTP ${response.status}`);
  } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('Request', describeFetchError(cause), { cause }); }
}
/** A last waiter cancels only its lease-scoped task, never another client's daemon. */
export async function convertPdf(_manager: DoclingServiceManager, service: RunningDoclingService, filePath: string,
  displayName: string, timeoutMs: bigint, control: ParseControl): Promise<JsonValue> {
  control.stage('reading_file');
  let bytes: Buffer;
  try { bytes = await readFile(filePath); }
  catch (cause) { throw new DoclingError('File', String(cause), { cause }); }
  if (control.isCancelled()) throw new DoclingError('Cancelled');
  const payload = buildConvertPdfPayload(bytes, displayName, timeoutMs); let responseFinished = false;
  const requestOwner = new AbortController();
  // Whole-document conversion has no total timeout; only each page is bounded by `page_timeout_ms`
  // inside the daemon while status polling watches daemon liveness. Disable undici's default 300s
  // headers/body timeouts so multi-page PDFs are never aborted mid-conversion.
  const dispatcher = new Agent({ connectTimeout: 10_000, headersTimeout: 0, bodyTimeout: 0 });
  const request = async (): Promise<JsonValue> => {
    try {
      const response = await undiciFetch(`${service.baseUrl}/v1/convert/source`, { method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Api-Key': service.token, [LEASE_HEADER]: service.leaseId, 'X-Docling-Request-Id': control.id,
      }, body: encodeCanonicalJsonValue(payload), signal: requestOwner.signal, dispatcher });
      const bytes = new Uint8Array(await response.arrayBuffer()); responseFinished = true;
      if (control.isCancelled() || response.status === 410) throw new DoclingError('Cancelled');
      if (!response.ok) throw conversionHttpError(response.status, bytes, control.id, timeoutMs);
      try { return decodeJsonValue(bytes); }
      catch (cause) { throw new DoclingError('InvalidResponse', String(cause), { cause }); }
    } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('Request', describeFetchError(cause), { cause }); }
  };
  const poll = async (): Promise<ParseProgress> => {
    try {
      const response = await fetch(`${service.baseUrl}/local-service/v1/conversions/${control.id}`, { headers: {
        'X-Api-Key': service.token, [LEASE_HEADER]: service.leaseId,
      }, signal: AbortSignal.timeout(2000) });
      if (!response.ok) throw new DoclingError('Request', `HTTP ${response.status}`);
      try { return ParseProgressSerde.decode(new Uint8Array(await response.arrayBuffer())); }
      catch (cause) { throw new DoclingError('InvalidResponse', String(cause), {cause}); }
    } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('Request', describeFetchError(cause), { cause }); }
  };
  control.stage('queued');
  try { return await forResponse(request(), poll, () => cancel(service, control.id), control, timeoutMs); }
  finally {
    requestOwner.abort();
    if (!responseFinished) void cancel(service, control.id).catch(() => { /* Original RemoteGuard best-effort cleanup, scoped to this exact request. */ });
    void dispatcher.close().catch(() => undefined);
  }
}
function describeFetchError(cause: unknown): string {
  const base = cause instanceof Error ? cause.message : String(cause);
  if (cause && typeof cause === 'object' && 'cause' in cause && cause.cause && typeof cause.cause === 'object') {
    const inner = cause.cause as { code?: unknown; message?: unknown };
    const code = typeof inner.code === 'string' ? inner.code : '';
    const detail = typeof inner.message === 'string' ? inner.message : '';
    const suffix = [code, detail].filter(Boolean).join(': ');
    if (suffix && !base.includes(suffix)) return `${base} (${suffix})`;
  }
  return base;
}
function conversionHttpError(status: number, bytes: Uint8Array, requestId: string, defaultTimeoutMs: bigint): DoclingError {
  const raw = new TextDecoder().decode(bytes);
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      if (parsed.error === 'page_timeout') {
        const page = typeof parsed.page === 'number' && Number.isInteger(parsed.page) && parsed.page > 0 ? parsed.page : undefined;
        const timeoutMs = typeof parsed.timeoutMs === 'number' && Number.isSafeInteger(parsed.timeoutMs) && parsed.timeoutMs > 0
          ? BigInt(parsed.timeoutMs) : defaultTimeoutMs;
        const cachedPages = typeof parsed.cachedPages === 'number' && Number.isInteger(parsed.cachedPages) ? parsed.cachedPages : undefined;
        const totalPages = typeof parsed.totalPages === 'number' && Number.isInteger(parsed.totalPages) ? parsed.totalPages : undefined;
        const lastError = typeof parsed.message === 'string' && parsed.message.trim()
          ? trimForMessage(parsed.message)
          : cachedPages !== undefined && totalPages !== undefined
            ? `已缓存 ${cachedPages}/${totalPages} 页，下次解析将自动续传`
            : '已完成的页面已缓存，下次解析将自动续传';
        return new DoclingError('ResponseTimeout', '', {
          timeout: { timeoutMs, requestId, lastError, page, cachedPages, totalPages },
        });
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return new DoclingError('Request', `Docling HTTP ${status}（任务 ID：${requestId}）：${trimForMessage(parsed.message)}`);
      }
    }
  } catch {
    // Non-JSON daemon error body falls back to trimmed raw text below.
  }
  return new DoclingError('Request', `Docling HTTP ${status}: ${trimForMessage(raw)}`);
}
function trimForMessage(value: string): string {
  const trimmed = value.trim(); const bytes = Buffer.from(trimmed);
  if (bytes.length <= 300) return trimmed;
  // Retain the original 300-byte bound without splitting a UTF-8 code point.
  let end = 300;
  while (end > 0) {
    const byte = bytes[end];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    end -= 1;
  }
  return `${bytes.subarray(0, end).toString('utf8')}…`;
}
export function buildConvertPdfPayload(bytes: Uint8Array, displayName: string, pageTimeoutMs?: bigint): JsonValue {
  const options: Record<string, JsonValue> = { from_formats: ['pdf'], to_formats: ['json'] };
  if (pageTimeoutMs !== undefined && pageTimeoutMs > 0n) options.page_timeout_ms = Number(pageTimeoutMs);
  return { sources: [{ kind: 'file', base64_string: Buffer.from(bytes).toString('base64'), filename: displayName }], options };
}
