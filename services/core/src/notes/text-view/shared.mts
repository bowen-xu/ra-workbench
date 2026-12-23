import { createHash } from 'node:crypto';
import { encodeCanonicalJsonValue, isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isDeepStrictEqual } from 'node:util';
import { address } from '@research-assistant/agent-core/text-patch';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { NoteDocument, NoteDocumentBlock } from '../model.mts';
import { validatePreserving } from '../document-validation.mts';
export type { JsonValue, NoteDocument, NoteDocumentBlock };
export type MutableBlock = { -readonly [Key in keyof NoteDocumentBlock]: Key extends 'children' ? MutableBlock[] : NoteDocumentBlock[Key] };
export type MutableDocument = { -readonly [Key in keyof NoteDocument]: Key extends 'blocks' ? MutableBlock[] : NoteDocument[Key] };
export type JsonObject = { [key: string]: JsonValue };
export function object(value: JsonValue | undefined, message = 'expected object'): JsonObject {
  if (!isJsonObject(value)) throw new Error(message); return value;
}
export function array(value: JsonValue | undefined, message = 'expected array'): JsonValue[] { if (!Array.isArray(value)) throw new Error(message); return value; }
export function get(value: JsonValue | undefined, key: string): JsonValue | undefined { return isJsonObject(value) ? value[key] : undefined; }
export function string(value: JsonValue | undefined, key: string): string { const entry = get(value, key); return typeof entry === 'string' ? entry : ''; }
export function equal(left: unknown, right: unknown): boolean { return isDeepStrictEqual(left, right); }
export function bytes(value: string): number { return Buffer.byteLength(value, 'utf8'); }
export function trim(value: string): string { return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''); }
export function mergeTextItems(items: readonly JsonValue[]): JsonValue[] {
  const result: JsonValue[] = [];
  for (const item of items) {
    if (string(item, 'type') === 'text' && string(item, 'text') === '') continue;
    const last = result.at(-1);
    if (string(item, 'type') === 'text' && last !== undefined && string(last, 'type') === 'text') {
      const left = structuredClone(object(last)), right = structuredClone(object(item)); delete left.text; delete right.text;
      if (equal(left, right)) { object(last).text = string(last, 'text') + string(item, 'text'); continue; }
    }
    result.push(structuredClone(item));
  }
  return result;
}
export function referenceId(kind: string, target: string): string {
  const path = address.parse(target), id = path.at(-1); if (!id) throw new Error('找不到文件对象');
  if (!equal(address.parse(address.reference(kind, id)), path)) throw new Error('object reference does not match its resource directory'); return id;
}
const EXTENSION_PENDING_ID = 'opaque.pending';
const SHA256_HEX = /^[0-9a-f]{64}$/u;
export function opaqueInlineExtension(item: JsonValue): { handle: string; label: string } {
  const existing = get(item, 'opaqueHandle');
  const handle = typeof existing === 'string' && SHA256_HEX.test(existing)
    ? existing
    : createHash('sha256').update(encodeCanonicalJsonValue(item)).digest('hex');
  const label = string(item, 'fallbackText') || string(item, 'extensionLabel');
  return { handle, label };
}
function visitInlineExtensionItems(blocks: readonly NoteDocumentBlock[], visitor: (items: JsonValue[], index: number, item: JsonObject) => void): void {
  const scanContainer = (container: JsonValue | undefined): void => {
    const items = get(container, 'items');
    if (!Array.isArray(items)) return;
    for (let index = 0; index < items.length; index++) {
      const entry = items[index];
      if (isJsonObject(entry) && entry.type === 'inlineExtension') visitor(items, index, entry);
    }
  };
  for (const block of blocks) {
    const kind = get(block.content, 'kind');
    if (kind === 'inline') scanContainer(block.content);
    else if (kind === 'table') {
      const rows = get(block.content, 'rows');
      if (Array.isArray(rows)) for (const row of rows) if (Array.isArray(row)) for (const cell of row) scanContainer(cell);
    }
    visitInlineExtensionItems(block.children, visitor);
  }
}
export function validateCandidate(document: NoteDocument, before: NoteDocument): void {
  if (document !== before) {
    const pool = new Map<string, JsonObject[]>();
    visitInlineExtensionItems(before.blocks, (_items, _index, item) => {
      const { handle, label } = opaqueInlineExtension(item);
      const key = JSON.stringify([handle, label]);
      const bucket = pool.get(key) ?? [];
      bucket.push(structuredClone(item));
      pool.set(key, bucket);
    });
    visitInlineExtensionItems(document.blocks, (_items, _index, item) => {
      if (Object.hasOwn(item, 'opaqueHandle')) return;
      if (item.extensionId === EXTENSION_PENDING_ID) throw new Error('opaque inline extensions must be preserved unchanged');
      const { handle, label } = opaqueInlineExtension(item);
      pool.get(JSON.stringify([handle, label]))?.shift();
    });
    visitInlineExtensionItems(document.blocks, (items, index, item) => {
      if (!Object.hasOwn(item, 'opaqueHandle')) return;
      const handle = item.opaqueHandle;
      if (typeof handle !== 'string' || !SHA256_HEX.test(handle)) throw new Error('opaque inline extensions must be preserved unchanged');
      const label = string(item, 'fallbackText') || string(item, 'extensionLabel');
      const match = pool.get(JSON.stringify([handle, label]))?.shift();
      if (!match) throw new Error('opaque inline extensions must be preserved unchanged');
      items[index] = structuredClone(match);
    });
  }
  const candidate = structuredClone(document) as MutableDocument;
  if (document === before) {
    visitInlineExtensionItems(candidate.blocks, (_items, _index, item) => { delete item.opaqueHandle; });
  }
  function visit(blocks: MutableBlock[]): void {
    for (const block of blocks) {
      const content = block.content, id = get(content, 'assetId');
      if (get(content, 'kind') === 'asset' && typeof id === 'string' && id.startsWith('import://')) {
        const handle = id.slice('import://'.length);
        if (!handle || bytes(handle) > 100 || handle.includes('/') || handle.includes('\0')) throw new Error('invalid import handle');
        object(content).assetId = '0'.repeat(64);
      }
      visit(block.children);
    }
  }
  visit(candidate.blocks); validatePreserving(candidate, before);
}
export function validateView(document: NoteDocument): void { validateCandidate(document, document); }
