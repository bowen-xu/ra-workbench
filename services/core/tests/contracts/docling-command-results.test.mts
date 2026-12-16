import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DoclingServiceStatusSerde, DoclingPingResultSerde, DoclingParseRunDetailSerde, DoclingPageOverlaySerde,
  ModelStatusSerde, ModelStorageReportSerde, ParseTaskStatusSerde, DoclingCommandErrorSerde} from '../../src/docling/command-results.mts';
import {unavailable} from '../../src/docling/model.mts';
import {initialModelStatus} from '../../src/docling/models.mts';
import {DoclingCommandError, DoclingError} from '../../src/docling/error.mts';

const text = (value: Uint8Array): string => Buffer.from(value).toString();

test('Docling status retains null fields and the original u16/u32 widths', () => {
  assert.equal(text(DoclingServiceStatusSerde.encode(unavailable('offline'))), '{"state":"unavailable","baseUrl":null,"port":null,"pid":null,"instanceId":null,"lastError":"offline","registryPath":null,"activeClientCount":null,"activeRequestCount":null}');
  const status = {...unavailable('offline'), port: 65535, pid: 4294967295, activeClientCount: 4294967295, activeRequestCount: 0};
  assert.match(text(DoclingServiceStatusSerde.encode(status)), /"port":65535,"pid":4294967295/);
  assert.throws(() => DoclingServiceStatusSerde.encode({...status, port: 65536}));
  assert.throws(() => DoclingServiceStatusSerde.encode({...status, pid: 4294967296}));
});

test('model storage and ping retain u64 values beyond JavaScript safe integers', () => {
  const maximum = 18446744073709551615n;
  assert.equal(text(ModelStorageReportSerde.encode({totalBytes: maximum, installedVersion: null, downloading: false})), '{"totalBytes":18446744073709551615,"installedVersion":null,"downloading":false}');
  assert.equal(text(ModelStorageReportSerde.encode({totalBytes: maximum, installedVersion: null, downloading: false, pageCacheBytes: 4096n})), '{"totalBytes":18446744073709551615,"installedVersion":null,"downloading":false,"pageCacheBytes":4096}');
  const status = {...initialModelStatus(), downloadedBytes: 9007199254740993n, totalBytes: maximum};
  assert.match(text(ModelStatusSerde.encode(status)), /"downloadedBytes":9007199254740993,"totalBytes":18446744073709551615,"lastError":null/);
  assert.match(text(DoclingPingResultSerde.encode({status: unavailable('offline'), latencyMs: maximum})), /,"latencyMs":18446744073709551615}$/);
  assert.throws(() => ModelStatusSerde.encode({...status, totalBytes: maximum + 1n}));
});

test('parse detail keeps flattened summary, exact JSON Values and original float spelling', () => {
  const detail = {id: 'run', itemId: 'item', attachmentId: 'attachment', contentSha256: 'hash', serviceBaseUrl: 'local',
    doclingStatus: 'success', parseStatus: 'completed', errorMessage: null, processingTimeSeconds: 1,
    createdAt: 'created', finishedAt: 'finished', jsonContent: {'2': 2n, '10': 10n}, rawResponse: {z: 1, a: 18446744073709551615n}};
  assert.equal(text(DoclingParseRunDetailSerde.encode(detail)), '{"id":"run","itemId":"item","attachmentId":"attachment","contentSha256":"hash","serviceBaseUrl":"local","doclingStatus":"success","parseStatus":"completed","errorMessage":null,"processingTimeSeconds":1.0,"createdAt":"created","finishedAt":"finished","jsonContent":{"10":10,"2":2},"rawResponse":{"a":18446744073709551615,"z":1.0}}');
});

test('page overlay keeps u32 page indexes, float geometry and explicit null metadata', () => {
  const overlay = {attachmentId: 'attachment', parseRunId: 'run', pageIndex: 4294967295, pageSize: null,
    items: [{id: 'item', kind: 'text', label: null, textPreview: null, regions: [{pageIndex: 0, rect: {x: -0, y: 1, width: 2.5, height: 3}}], rawRef: '#/texts/0'}]};
  assert.equal(text(DoclingPageOverlaySerde.encode(overlay)), '{"attachmentId":"attachment","parseRunId":"run","pageIndex":4294967295,"pageSize":null,"items":[{"id":"item","kind":"text","label":null,"textPreview":null,"regions":[{"pageIndex":0,"rect":{"x":-0.0,"y":1.0,"width":2.5,"height":3.0}}],"rawRef":"#/texts/0"}]}');
  assert.throws(() => DoclingPageOverlaySerde.encode({...overlay, pageIndex: -1}));
});

test('parse task progress stays flattened and command errors expose only original code/message', () => {
  const error = new DoclingCommandError(new DoclingError('Disabled', '', {cause: new Error('INTERNAL_SENTINEL')}));
  const status = {id: 'task', state: 'failed' as const, stage: 'parsing', completedPages: 9007199254740993n,
    totalPages: 18446744073709551615n, parseRunId: null, error};
  assert.equal(text(ParseTaskStatusSerde.encode(status)), '{"id":"task","state":"failed","stage":"parsing","completedPages":9007199254740993,"totalPages":18446744073709551615,"parseRunId":null,"error":{"code":"disabled","message":"Docling 服务未启用"}}');
  assert.equal(text(DoclingCommandErrorSerde.encode(error)), '{"code":"disabled","message":"Docling 服务未启用"}');
});

test('response timeout error retains the actual task identity and last safe status', () => {
  const error = new DoclingCommandError(new DoclingError('ResponseTimeout', '', {timeout: {timeoutMs: 2000n, requestId: 'synthetic-task', lastError: 'HTTP 503'}}));
  const wire = text(DoclingCommandErrorSerde.encode(error));
  assert.match(wire, /"code":"response_timeout"/);
  assert.match(wire, /synthetic-task/); assert.match(wire, /HTTP 503/); assert.match(wire, /2000/);
});
