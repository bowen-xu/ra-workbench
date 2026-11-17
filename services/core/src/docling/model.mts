/** Original core/docling/model.rs DTOs; names retain the serialized camelCase contract. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface DoclingSettingsDraft {
  enabled: boolean;
  modelManifestUrl: string;
  defaultPort: number;
  fallbackStartPort: number;
  fallbackEndPort: number;
  idleShutdownMs: number;
  requestTimeoutMs: number;
}

export interface DoclingSettings extends DoclingSettingsDraft { updatedAt: string }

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

export interface DoclingPingResult { status: DoclingServiceStatus; latencyMs: number }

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
