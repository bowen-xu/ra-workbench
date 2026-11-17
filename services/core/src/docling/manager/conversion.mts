import { readFile } from 'node:fs/promises';
import { DoclingError } from '../error.mts';
import type { DoclingServiceManager, RunningDoclingService } from '../manager.mts';
import type { JsonValue } from '../model.mts';
import { LEASE_HEADER } from '../protocol.mts';
import type { ParseControl, ParseProgress } from '../task-control.mts';
import { forResponse } from './conversion/wait.mts';

async function cancel(service: RunningDoclingService, id: string): Promise<void> {
  try {
    const response = await fetch(`${service.baseUrl}/local-service/v1/conversions/${id}`, {
      method: 'DELETE', headers: { 'X-Api-Key': service.token, [LEASE_HEADER]: service.leaseId }, signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new DoclingError('Request', `HTTP ${response.status}`);
  } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('Request', String(cause), { cause }); }
}
/** A last waiter cancels only its lease-scoped task, never another client's daemon. */
export async function convertPdf(_manager: DoclingServiceManager, service: RunningDoclingService, filePath: string,
  displayName: string, timeoutMs: number, control: ParseControl): Promise<JsonValue> {
  control.stage('reading_file');
  let bytes: Buffer;
  try { bytes = await readFile(filePath); }
  catch (cause) { throw new DoclingError('File', String(cause), { cause }); }
  if (control.isCancelled()) throw new DoclingError('Cancelled');
  const payload = buildConvertPdfPayload(bytes, displayName); let responseFinished = false;
  const requestOwner = new AbortController();
  const request = async (): Promise<JsonValue> => {
    try {
      const response = await fetch(`${service.baseUrl}/v1/convert/source`, { method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Api-Key': service.token, [LEASE_HEADER]: service.leaseId, 'X-Docling-Request-Id': control.id,
      }, body: JSON.stringify(payload), signal: requestOwner.signal });
      const text = await response.text(); responseFinished = true;
      if (control.isCancelled() || response.status === 410) throw new DoclingError('Cancelled');
      if (!response.ok) throw new DoclingError('Request', `Docling HTTP ${response.status}: ${trimForMessage(text)}`);
      try { return JSON.parse(text) as JsonValue; }
      catch (cause) { throw new DoclingError('InvalidResponse', String(cause), { cause }); }
    } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('Request', String(cause), { cause }); }
  };
  const poll = async (): Promise<ParseProgress> => {
    try {
      const response = await fetch(`${service.baseUrl}/local-service/v1/conversions/${control.id}`, { headers: {
        'X-Api-Key': service.token, [LEASE_HEADER]: service.leaseId,
      }, signal: AbortSignal.timeout(2000) });
      if (!response.ok) throw new DoclingError('Request', `HTTP ${response.status}`);
      const value: unknown = await response.json();
      if (!value || typeof value !== 'object' || !('stage' in value) || typeof value.stage !== 'string'
        || !('completedPages' in value) || typeof value.completedPages !== 'number' || !Number.isSafeInteger(value.completedPages) || value.completedPages < 0
        || !('totalPages' in value) || typeof value.totalPages !== 'number' || !Number.isSafeInteger(value.totalPages) || value.totalPages < 0) {
        throw new DoclingError('InvalidResponse', 'invalid parse progress');
      }
      return { stage: value.stage, completedPages: value.completedPages, totalPages: value.totalPages };
    } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('Request', String(cause), { cause }); }
  };
  control.stage('queued');
  try { return await forResponse(request(), poll, () => cancel(service, control.id), control, timeoutMs); }
  finally {
    requestOwner.abort();
    if (!responseFinished) void cancel(service, control.id).catch(() => { /* Original RemoteGuard best-effort cleanup, scoped to this exact request. */ });
  }
}
function trimForMessage(value: string): string {
  const trimmed = value.trim(); const bytes = Buffer.from(trimmed);
  if (bytes.length <= 300) return trimmed;
  // Retain the original 300-byte bound without splitting a UTF-8 code point.
  let end = 300; while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return `${bytes.subarray(0, end).toString('utf8')}…`;
}
export function buildConvertPdfPayload(bytes: Uint8Array, displayName: string): JsonValue {
  return { sources: [{ kind: 'file', base64_string: Buffer.from(bytes).toString('base64'), filename: displayName }],
    options: { from_formats: ['pdf'], to_formats: ['json'] } };
}
