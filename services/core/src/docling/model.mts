/** Original core/docling/model.rs DTOs; names retain the serialized camelCase contract. */
export type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Shape} from '@research-assistant/workbench-backend-sdk/serde';

export interface DoclingSettingsDraft {
  enabled: boolean;
  modelManifestUrl: string;
  defaultPort: number;
  fallbackStartPort: number;
  fallbackEndPort: number;
  idleShutdownMs: bigint;
  requestTimeoutMs: bigint;
}

export interface DoclingSettings extends DoclingSettingsDraft { updatedAt: string }

const port: Shape = {kind: 'validated', shape: {kind: 'u32'}, validate(value) {
  if (typeof value !== 'number' || value > 65535) throw new RangeError('invalid u16 port');
}};
const settingsFields = {
  enabled: {shape: {kind: 'bool'}}, modelManifestUrl: {shape: {kind: 'string'}},
  defaultPort: {shape: port}, fallbackStartPort: {shape: port}, fallbackEndPort: {shape: port},
  idleShutdownMs: {shape: {kind: 'u64'}}, requestTimeoutMs: {shape: {kind: 'u64'}},
} as const;
export const DoclingSettingsDraftSerde = defineSerde<DoclingSettingsDraft>({kind: 'struct', denyUnknown: false, fields: settingsFields});
export const DoclingSettingsSerde = defineSerde<DoclingSettings>({kind: 'struct', denyUnknown: false,
  fields: {...settingsFields, updatedAt: {shape: {kind: 'string'}}}});

export interface DoclingServiceStatus {
  state: string;
  baseUrl: string | null;
  port: number | null;
  pid: number | null;
  instanceId: string | null;
  lastError: string | null;
  registryPath: string | null;
  activeClientCount: number | null;
  activeRequestCount: number | null;
}

export interface DoclingPingResult { status: DoclingServiceStatus; latencyMs: bigint }

export function unavailable(message: string): DoclingServiceStatus {
  return {
    state: 'unavailable', baseUrl: null, port: null, pid: null, instanceId: null,
    lastError: message, registryPath: null, activeClientCount: null, activeRequestCount: null,
  };
}

export interface DoclingParseRunSummary {
  id: string;
  itemId: string;
  attachmentId: string;
  contentSha256: string;
  serviceBaseUrl: string;
  doclingStatus: string;
  parseStatus: string;
  errorMessage: string | null;
  processingTimeSeconds: number | null;
  createdAt: string;
  finishedAt: string;
}

/** Serde flatten keeps the summary fields directly on the detail response. */
export interface DoclingParseRunDetail extends DoclingParseRunSummary {
  jsonContent: JsonValue | null;
  rawResponse: JsonValue;
}

export interface DoclingOverlayRect { x: number; y: number; width: number; height: number }
export interface DoclingOverlayRegion { pageIndex: number; rect: DoclingOverlayRect }
export interface DoclingOverlayItem {
  id: string;
  kind: string;
  label: string | null;
  textPreview: string | null;
  regions: DoclingOverlayRegion[];
  rawRef: string;
}
export interface DoclingPageSize { width: number; height: number }
export interface DoclingPageOverlay {
  attachmentId: string;
  parseRunId: string;
  pageIndex: number;
  pageSize: DoclingPageSize | null;
  items: DoclingOverlayItem[];
}
