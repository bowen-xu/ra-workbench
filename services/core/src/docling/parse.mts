/** Original conversion boundary; preparation owns cache and concurrent requests. */
import { setTimeout as delay } from 'node:timers/promises';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../storage/app-store.mts';
import { DoclingError } from './error.mts';
import type { DoclingServiceManager } from './manager.mts';
import type { DoclingParseRunDetail, JsonValue } from './model.mts';
import type { ParseControl } from './task-control.mts';
import * as repository from './repository.mts';
import { prepare } from './parse/input.mts';

export async function convert(store: AppStore, manager: DoclingServiceManager, itemId: string,
  attachmentId: string, control: ParseControl): Promise<DoclingParseRunDetail> {
  const [settings, filePath, displayName, contentSha256] = await prepare(store, itemId, attachmentId);
  control.stage('connecting');
  const connect = manager.requireConnected(settings);
  // One connection operation remains in flight while status ticks and cancellation race it.
  const connected = connect.then(service => ({ type: 'connected' as const, service }));
  const cancelled = control.cancelled().then(() => ({ type: 'cancelled' as const }));
  let service: Awaited<typeof connect>;
  for (;;) {
    const tickController = new AbortController();
    const tick = delay(300, { type: 'tick' as const }, { signal: tickController.signal });
    const result = await Promise.race([connected, cancelled, tick]).finally(() => tickController.abort());
    if (result.type === 'connected') { service = result.service; break; }
    if (result.type === 'cancelled') throw new DoclingError('Cancelled');
    if (manager.status().state === 'starting') control.stage('starting_service');
  }
  const rawResponse = await manager.convertPdf(service, filePath, displayName, settings.requestTimeoutMs, control);
  const response = jsonObject(rawResponse);
  const doclingStatus = typeof response?.status === 'string' ? response.status : 'unknown';
  const [parseStatus, jsonContent] = parsedDocument(rawResponse);
  const errors = response?.errors;
  const errorMessage = Array.isArray(errors) && errors.length
    ? errors.map(error => Buffer.from(encodeCanonicalJsonValue(error)).toString('utf8')).join('\n') : null;
  const time = response?.processing_time;
  const processingTimeSeconds = typeof time === 'number' || typeof time === 'bigint' ? Number(time) : null;
  if (control.isCancelled()) throw new DoclingError('Cancelled');
  control.stage('saving');
  const guard = await store.connection();
  try {
    return await repository.saveParseResponse(guard.raw, {
      itemId, attachmentId, contentSha256, serviceBaseUrl: service.baseUrl, doclingStatus,
      parseStatus, jsonContent, rawResponse, errorMessage, processingTimeSeconds,
    });
  } finally { await guard.close(); }
}

function jsonObject(value: JsonValue | undefined): Readonly<Record<string, JsonValue>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, JsonValue>> : null;
}

export function parsedDocument(response: JsonValue): readonly [string, JsonValue | null] {
  const root = jsonObject(response);
  const document = jsonObject(jsonObject(root?.document)?.json_content);
  const status = document && (root?.status === 'success' || root?.status === 'partial_success') ? root.status : 'failure';
  return [status, document];
}
