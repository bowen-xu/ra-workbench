// HeaderMap multiplicity, discovery versions, MIME normalization, and RFC2047 UTF-8 Q/B decoding.
import type {IncomingMessage} from 'node:http';
import {decodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Shared} from './index.mts';

export const TOKEN_HEADER = 'x-research-assistant-token';
export const INSTANCE_HEADER = 'x-research-assistant-instance-id';
export const API_VERSION = '2';
export const MAX_PDF_BYTES = 64 * 1024 * 1024;
export const MAX_JSON_BYTES = 1024 * 1024;

export type Headers = readonly (readonly [string, string])[];
export type CaptureEventKind = 'item' | 'attachment' | 'tags';

const BINARY_ROUTES = new Set(['saveAttachment', 'saveStandaloneAttachment']);
const GET_ALLOWED_ROUTES = new Set([
  'ping',
  'getClientHostnames',
  'hasAttachmentResolvers',
  'getSelectedCollection',
  'delaySync',
  'proxies',
]);
const CREATED_STATUS_ROUTES = new Set([
  'saveItems',
  'saveSnapshot',
  'saveAttachment',
  'saveStandaloneAttachment',
]);

const DEFAULT_PING_PREFS = {
  downloadAssociatedFiles: true,
  automaticSnapshots: false,
  reportActiveURL: false,
  supportsTagsAutocomplete: false,
  canUserAddNote: false,
} as const;

const DEFAULT_PING_CAPABILITIES = {
  pdf: true,
  snapshots: false,
  openAccessResolver: false,
  documentRecognition: false,
} as const;

export function headersOf(request: IncomingMessage): Headers {
  const output: [string, string][] = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    output.push([request.rawHeaders[index]!.toLowerCase(), request.rawHeaders[index + 1]!]);
  }
  return output;
}

export function values(headers: Headers, key: string): string[] {
  return headers.filter(([name]) => name === key).map(([, value]) => value);
}

export function first(headers: Headers, key: string): string | undefined {
  const value = values(headers, key)[0];
  return value !== undefined && /^[\x20-\x7e\t]*$/u.test(value) ? value : undefined;
}

export function extensionOrigin(value: string): boolean {
  return /^chrome-extension:\/\/[a-p]{32}$/u.test(value);
}

export function normalizeMimeType(value: string | undefined): string {
  return value === undefined ? '' : value.split(';')[0]!.trim().toLowerCase();
}

export function isBinaryRoute(route: string): boolean {
  return BINARY_ROUTES.has(route);
}

export function isGetAllowedRoute(route: string): boolean {
  return GET_ALLOWED_ROUTES.has(route);
}

export function isCreatedStatusRoute(route: string): boolean {
  return CREATED_STATUS_ROUTES.has(route);
}

export function captureEventKind(route: string): CaptureEventKind | null {
  if (route === 'saveItems' || route === 'saveSnapshot') return 'item';
  if (route === 'saveAttachment' || route === 'saveStandaloneAttachment' || route === 'saveAttachmentFromResolver') {
    return 'attachment';
  }
  if (route === 'updateSession') return 'tags';
  return null;
}

export function validateHeaders(headers: Headers, host: string): void {
  if (values(headers, 'host').length !== 1 || values(headers, 'origin').length > 1) throw 400;
  if (first(headers, 'host') !== host) throw 400;
  const origins = values(headers, 'origin');
  if (origins.length && !extensionOrigin(first(headers, 'origin') ?? '')) throw 403;
  if (
    values(headers, 'x-research-assistant-connector-api-version').length !== 1
    || first(headers, 'x-research-assistant-connector-api-version') !== API_VERSION
  ) {
    throw 412;
  }
}

export function sessionId(query: string | null): string {
  if (query === null) throw 400;
  const equals = query.indexOf('=');
  if (equals < 0) throw 400;
  const key = query.slice(0, equals);
  const value = query.slice(equals + 1);
  if (key !== 'sessionID' || value.includes('&') || value === '' || Buffer.byteLength(value) > 768) throw 400;
  const source = Buffer.from(value);
  const bytes: number[] = [];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === 37 && i + 2 < source.length && /^[0-9a-f]{2}$/iu.test(source.subarray(i + 1, i + 3).toString('ascii'))) {
      bytes.push(Number.parseInt(source.subarray(i + 1, i + 3).toString(), 16));
      i += 2;
    } else {
      bytes.push(source[i]!);
    }
  }
  try {
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Uint8Array.from(bytes));
  } catch {
    throw 400;
  }
}

export function attachmentMetadata(headers: Headers): JsonValue {
  if (normalizeMimeType(first(headers, 'content-type')) !== 'application/pdf') throw 415;
  const raw = first(headers, 'x-metadata');
  if (raw === undefined || Buffer.byteLength(raw) > 16384) throw 400;
  let metadata: JsonValue;
  try {
    metadata = decodeJsonValue(Buffer.from(raw));
  } catch {
    throw 400;
  }
  if (!isJsonObject(metadata)) throw 400;
  const result = {...metadata};
  const type = result.contentType;
  if (typeof type === 'string' && normalizeMimeType(type) !== 'application/pdf') throw 415;
  if (typeof result.title === 'string') result.title = decodeTitle(result.title);
  return result;
}

function decodeQuotedPrintableWord(encoded: string): number[] {
  const source = Buffer.from(encoded, 'utf8');
  const output: number[] = [];
  for (let index = 0; index < source.length; index++) {
    const byte = source[index]!;
    if (byte === 95) {
      output.push(32);
    } else if (byte === 61) {
      const pair = source.subarray(index + 1, index + 3).toString('ascii');
      if (pair.length !== 2 || !/^[0-9a-f]{2}$/iu.test(pair)) throw 400;
      output.push(Number.parseInt(pair, 16));
      index += 2;
    } else {
      output.push(byte);
    }
  }
  return output;
}

function decodeBase64Word(encoded: string): number[] {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) {
    throw 400;
  }
  return [...Buffer.from(encoded, 'base64')];
}

export function decodeTitle(value: string): string {
  if (Buffer.byteLength(value) > 8192) throw 400;
  if (!value.startsWith('=?')) return value;
  const output: number[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    const match = /^=\?([^?\s]+)\?([^?\s]+)\?([^?]*)\?=/u.exec(value.slice(cursor));
    if (match === null) throw 400;
    const charset = match[1]!.toLowerCase();
    const encoding = match[2]!.toLowerCase();
    const encoded = match[3]!;
    if (charset !== 'utf-8') throw 400;
    if (encoding === 'q') {
      output.push(...decodeQuotedPrintableWord(encoded));
    } else if (encoding === 'b') {
      output.push(...decodeBase64Word(encoded));
    } else {
      throw 400;
    }
    cursor += match[0].length;
    if (cursor < value.length) {
      const whitespace = /^[ \t]+/u.exec(value.slice(cursor));
      if (whitespace === null || cursor + whitespace[0].length >= value.length) throw 400;
      cursor += whitespace[0].length;
    }
  }
  try {
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Uint8Array.from(output));
  } catch {
    throw 400;
  }
}

function mergeBooleanFlags<T extends Record<string, boolean>>(
  defaults: T,
  source: JsonValue | undefined,
): Record<string, boolean> {
  const merged: Record<string, boolean> = {...defaults};
  if (!isJsonObject(source)) return merged;
  for (const key of Object.keys(defaults)) {
    const value = source[key];
    if (typeof value === 'boolean') merged[key] = value;
  }
  return merged;
}

export function ping(shared: Shared, pluginResponse?: JsonValue): JsonValue {
  const pluginObject = isJsonObject(pluginResponse) ? pluginResponse : null;
  const prefsSource = pluginObject !== null
    ? (isJsonObject(pluginObject.prefs) ? pluginObject.prefs : pluginObject)
    : undefined;
  const capabilitiesSource = pluginObject !== null
    ? (isJsonObject(pluginObject.capabilities) ? pluginObject.capabilities : pluginObject)
    : undefined;
  return {
    application: 'research-assistant',
    version: shared.version,
    connectorApiVersion: 2,
    environment: shared.environment,
    receiverId: shared.identity.id(),
    instanceId: shared.instanceId,
    connectionToken: shared.connectionToken,
    prefs: mergeBooleanFlags(DEFAULT_PING_PREFS, prefsSource),
    capabilities: mergeBooleanFlags(DEFAULT_PING_CAPABILITIES, capabilitiesSource),
  };
}
