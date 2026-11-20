import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {attachmentMetadata, type Headers} from '../../src/browser-connector/protocol.mts';
import {filterReadValue} from '../../src/runtime-plugins/literature-trace/service/structured-source/worker.mts';
import type {AuthorizedStructuredRead} from '../../src/agent/context-session/resource-tools/structured-runtime.mts';
import {Error as ContextError} from '../../src/agent/context-session.mts';
import {EntriesSerde, type Entries} from '../../src/notes/metadata-entry-history.mts';
import {fields, pending} from '../../src/structured-resources/content.mts';

function headers(value: JsonValue): Headers {return [['content-type', 'application/pdf'], ['x-metadata', Buffer.from(encodeJsonValue(value)).toString()]];}

test('capture metadata accepts only objects and preserves exact payload fields while decoding titles', () => {
  const exact = 18446744073709551615n;
  const value = attachmentMetadata(headers({contentType: 'application/pdf', title: '=?UTF-8?Q?=E8=AE=BA=E6=96=87_PDF?=', exact}));
  assert.deepEqual(value, {contentType: 'application/pdf', title: '论文 PDF', exact});
  for (const input of [null, [], [1n], 'string', true, 1n]) assert.throws(() => attachmentMetadata(headers(input)), error => error === 400);
  assert.throws(() => attachmentMetadata(headers({contentType: 'text/html'})), error => error === 415);
});

test('structured reads retain the authorized attachment and all selected page and region limits', () => {
  const identity = {sourceId: 'source', kind: 'paper' as const, resourceId: 'paper', revision: 'revision', anchor: null, text: ''};
  const authorized: AuthorizedStructuredRead = {paperId: 'paper', attachmentId: 'att', pageIndex: 1, scopes: [['att', 1]], identity, name: 'synthetic', sourceUrl: null, fileId: null};
  const samePage = {id: 'one', attachmentId: 'att', pageIndex: 1n, regions: [{pageIndex: 1n}], exact: 18446744073709551615n};
  const emptyRegions = {id: 'empty', attachmentId: 'att', pageIndex: 1n, regions: []};
  const crossRegion = {id: 'cross', attachmentId: 'att', pageIndex: 1n, regions: [{pageIndex: 2n}]};
  const two = {id: 'two', attachmentId: 'att', pageIndex: 2n, regions: [{pageIndex: 2n}]};
  const missingRegions = {id: 'no-regions', attachmentId: 'att', pageIndex: 1n};
  const invalidRegion = {id: 'invalid-region', attachmentId: 'att', pageIndex: 1n, regions: [null]};
  const value = Object.freeze({snapshotId: 'synthetic', items: Object.freeze([null, false, [], samePage, crossRegion, two, emptyRegions, missingRegions, invalidRegion, {...samePage, attachmentId: 'other'}])});
  assert.deepEqual(filterReadValue(value, authorized), {snapshotId: 'synthetic', items: [samePage, emptyRegions]});
  assert.equal(value.items.length, 10);
  assert.deepEqual(filterReadValue(value, {...authorized, pageIndex: null}), {snapshotId: 'synthetic', items: [samePage, crossRegion, two, emptyRegions, missingRegions, invalidRegion]});
  for (const invalid of [null, [], {items: null}, {items: {}}]) assert.throws(() => filterReadValue(invalid, authorized), ContextError);
});

test('recursive note entrance history retains nested identities and exact version values', () => {
  const value: Entries = {pageId: 'page', baseline: [], saved: [{block: {id: 'root', type: 'paragraph', props: {}, content: {kind: 'inline', items: []}, children: []}, children: [{id: 'child', children: [{id: 'nested', children: []}]}], index: 18446744073709551615n, parentId: null, previousId: null, nextId: null}]};
  const bytes = EntriesSerde.encode(value), decoded = EntriesSerde.decode(bytes);
  assert.deepEqual(decoded, value);
  assert.deepEqual(decodeJsonValue(EntriesSerde.encode(decoded)), decodeJsonValue(bytes));
});

test('structured field identity preserves retained data, metadata and array fallback', () => {
  const value = {fields: [{field: 'title', text: 'synthetic'}], retainedFields: [{id: 'future', exact: 18446744073709551615n}], version: 1n};
  const before = structuredClone(value), result = fields({some: value});
  assert.deepEqual(value, before);
  assert.deepEqual(result.get('$retained:future'), value.retainedFields[0]);
  assert.deepEqual(result.get('$metadata'), {version: 1n});
  assert.deepEqual(result.get('$order'), ['title']);
  assert.deepEqual(pending({some: value}, {some: {...value, version: 2n}}), ['$metadata']);
  assert.deepEqual([...fields({some: []})], [['content', []]]);
});
