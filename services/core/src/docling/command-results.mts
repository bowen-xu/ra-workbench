// Original core/docling output contracts at Workbench c54f796. No service/model execution.
import {defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {DoclingServiceStatus, DoclingPingResult, DoclingParseRunSummary, DoclingParseRunDetail,
  DoclingOverlayRect, DoclingOverlayRegion, DoclingOverlayItem, DoclingPageSize, DoclingPageOverlay} from './model.mts';
import type {ModelStatus} from './models.mts';
import type {ModelStorageReport} from './models/storage.mts';
import type {ParseTaskStatus} from './tasks.mts';
import {DoclingCommandError} from './error.mts';

export const DoclingServiceStatusSerde = defineSerde<DoclingServiceStatus>({kind: 'struct', denyUnknown: false, fields: {
  state: {shape: {kind: 'string'}}, baseUrl: {shape: {kind: 'option', item: {kind: 'string'}}},
  port: {shape: {kind: 'option', item: {kind: 'u16'}}}, pid: {shape: {kind: 'option', item: {kind: 'u32'}}},
  instanceId: {shape: {kind: 'option', item: {kind: 'string'}}}, lastError: {shape: {kind: 'option', item: {kind: 'string'}}},
  registryPath: {shape: {kind: 'option', item: {kind: 'string'}}},
  activeClientCount: {shape: {kind: 'option', item: {kind: 'u32'}}}, activeRequestCount: {shape: {kind: 'option', item: {kind: 'u32'}}},
}});
export const DoclingPingResultSerde = defineSerde<DoclingPingResult>({kind: 'struct', denyUnknown: false, fields: {
  status: {shape: DoclingServiceStatusSerde.shape}, latencyMs: {shape: {kind: 'u64'}},
}});
const summaryFields = {
  id: {shape: {kind: 'string'}}, itemId: {shape: {kind: 'string'}}, attachmentId: {shape: {kind: 'string'}},
  contentSha256: {shape: {kind: 'string'}}, serviceBaseUrl: {shape: {kind: 'string'}}, doclingStatus: {shape: {kind: 'string'}},
  parseStatus: {shape: {kind: 'string'}}, errorMessage: {shape: {kind: 'option', item: {kind: 'string'}}},
  processingTimeSeconds: {shape: {kind: 'option', item: {kind: 'f64'}}},
  createdAt: {shape: {kind: 'string'}}, finishedAt: {shape: {kind: 'string'}},
} as const;
export const DoclingParseRunSummarySerde = defineSerde<DoclingParseRunSummary>({kind: 'struct', denyUnknown: false, fields: summaryFields});
/** The TS owner already flattens summary; preserve the original flattened field sequence. */
export const DoclingParseRunDetailSerde = defineSerde<DoclingParseRunDetail>({kind: 'struct', denyUnknown: false, fields: {
  ...summaryFields, jsonContent: {shape: {kind: 'option', item: {kind: 'json'}}}, rawResponse: {shape: {kind: 'json'}},
}});
export const DoclingOverlayRectSerde = defineSerde<DoclingOverlayRect>({kind: 'struct', denyUnknown: false, fields: {
  x: {shape: {kind: 'f64'}}, y: {shape: {kind: 'f64'}}, width: {shape: {kind: 'f64'}}, height: {shape: {kind: 'f64'}},
}});
export const DoclingOverlayRegionSerde = defineSerde<DoclingOverlayRegion>({kind: 'struct', denyUnknown: false, fields: {
  pageIndex: {shape: {kind: 'u32'}}, rect: {shape: DoclingOverlayRectSerde.shape},
}});
export const DoclingOverlayItemSerde = defineSerde<DoclingOverlayItem>({kind: 'struct', denyUnknown: false, fields: {
  id: {shape: {kind: 'string'}}, kind: {shape: {kind: 'string'}}, label: {shape: {kind: 'option', item: {kind: 'string'}}},
  textPreview: {shape: {kind: 'option', item: {kind: 'string'}}}, regions: {shape: {kind: 'array', item: DoclingOverlayRegionSerde.shape}},
  rawRef: {shape: {kind: 'string'}},
}});
export const DoclingPageSizeSerde = defineSerde<DoclingPageSize>({kind: 'struct', denyUnknown: false, fields: {
  width: {shape: {kind: 'f64'}}, height: {shape: {kind: 'f64'}},
}});
export const DoclingPageOverlaySerde = defineSerde<DoclingPageOverlay>({kind: 'struct', denyUnknown: false, fields: {
  attachmentId: {shape: {kind: 'string'}}, parseRunId: {shape: {kind: 'string'}}, pageIndex: {shape: {kind: 'u32'}},
  pageSize: {shape: {kind: 'option', item: DoclingPageSizeSerde.shape}}, items: {shape: {kind: 'array', item: DoclingOverlayItemSerde.shape}},
}});
export const ModelStatusSerde = defineSerde<ModelStatus>({kind: 'struct', denyUnknown: false, fields: {
  state: {shape: {kind: 'string'}}, installedVersion: {shape: {kind: 'option', item: {kind: 'string'}}},
  availableVersion: {shape: {kind: 'option', item: {kind: 'string'}}}, installedIdentity: {shape: {kind: 'option', item: {kind: 'string'}}},
  availableIdentity: {shape: {kind: 'option', item: {kind: 'string'}}}, downloadedBytes: {shape: {kind: 'u64'}}, totalBytes: {shape: {kind: 'u64'}},
  lastError: {shape: {kind: 'option', item: {kind: 'string'}}},
}});
export const ModelStorageReportSerde = defineSerde<ModelStorageReport>({kind: 'struct', denyUnknown: false, fields: {
  totalBytes: {shape: {kind: 'u64'}}, installedVersion: {shape: {kind: 'option', item: {kind: 'string'}}}, downloading: {shape: {kind: 'bool'}},
  pageCacheBytes: {shape: {kind: 'option', item: {kind: 'u64'}}, skipNone: true},
}});
const errorFields = {kind: 'struct', denyUnknown: false, fields: {
  code: {shape: {kind: 'string'}}, message: {shape: {kind: 'string'}},
}} as const;
export const DoclingCommandErrorSerde = defineSerde<DoclingCommandError>({kind: 'custom',
  read() {throw new Error('Docling command errors are serialize-only');},
  write(value) {
    if (!(value instanceof DoclingCommandError)) throw new TypeError('Docling command error required');
    return writeShape(errorFields, value);
  },
});
export const ParseTaskStatusSerde = defineSerde<ParseTaskStatus>({kind: 'struct', denyUnknown: false, fields: {
  id: {shape: {kind: 'string'}}, state: {shape: {kind: 'string'}}, stage: {shape: {kind: 'string'}},
  completedPages: {shape: {kind: 'usize'}}, totalPages: {shape: {kind: 'usize'}},
  parseRunId: {shape: {kind: 'option', item: {kind: 'string'}}}, error: {shape: {kind: 'option', item: DoclingCommandErrorSerde.shape}},
}});
