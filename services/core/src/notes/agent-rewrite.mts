import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original core/notes/agent_rewrite.rs. Frozen evidence previews cannot persist documents.
import {createHash} from 'node:crypto';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NoteDocumentBlockSerde, type NoteDocument, type NoteDocumentBlock} from './model.mts';
import {validateDocument} from './document-validation.mts';
import {jsonParse, jsonString, jsonField, jsonText, jsonValueEqual} from './sql-values.mts';
export {candidate} from './agent-rewrite/candidate.mts';
export interface InlineRewrite {readonly blockId: string; readonly content: JsonValue}
export interface BlockRewritePreview {readonly blockId: string; readonly before: JsonValue; readonly after: JsonValue}
export const InlineRewriteSerde = defineSerde<InlineRewrite>({kind: 'struct', denyUnknown: true, fields: {blockId: {shape: {kind: 'string'}}, content: {shape: {kind: 'json'}}}});
export interface FrozenNote {readonly schemaVersion: number; readonly pageId: string; readonly title: string; readonly pageRevision: bigint; readonly blocks: readonly NoteDocumentBlock[]}
export interface Anchor {readonly schemaVersion: number; readonly pageId: string; readonly pageRevision: bigint; readonly blockId: string | null}
const FrozenNoteSerde = defineSerde<FrozenNote>({kind: 'struct', denyUnknown: true, fields: {
  schemaVersion: {shape: {kind: 'u8'}}, pageId: {shape: {kind: 'uuid'}}, title: {shape: {kind: 'string'}}, pageRevision: {shape: {kind: 'i64'}},
  blocks: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => NoteDocumentBlockSerde.shape}}},
}});
const AnchorSerde = defineSerde<Anchor>({kind: 'struct', denyUnknown: true, fields: {
  schemaVersion: {shape: {kind: 'u8'}}, pageId: {shape: {kind: 'uuid'}}, pageRevision: {shape: {kind: 'i64'}}, blockId: {shape: {kind: 'option', item: {kind: 'string'}}},
}});
function fail(message: string): never {throw new Error(message);}
const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
export function preview(source: ContextText, edits: readonly InlineRewrite[]): BlockRewritePreview[] {return previewFrozen(decodeSource(source)[0], edits);}
export function decodeSource(source: ContextText): readonly [FrozenNote, Anchor] {
  if (source.kind !== 'note' || Buffer.byteLength(source.text) > 8 * 1024 * 1024) fail('invalid source or edit budget');
  let frozen: FrozenNote, raw: JsonValue;
  try {raw = jsonParse(source.text); frozen = FrozenNoteSerde.decode(new TextEncoder().encode(source.text));} catch {return fail('invalid source');}
  if (!jsonValueEqual(writeShape(FrozenNoteSerde.shape, frozen), raw)) fail('unsupported source fields');
  if (source.anchor == null) fail('missing anchor');
  let anchor: Anchor, rawAnchor: JsonValue;
  try {rawAnchor = jsonParse(source.anchor); anchor = AnchorSerde.decode(new TextEncoder().encode(source.anchor));} catch {return fail('invalid anchor');}
  if (!jsonValueEqual(writeShape(AnchorSerde.shape, anchor), rawAnchor)) fail('unsupported anchor fields');
  const identity = jsonString([anchor.pageId, anchor.blockId]);
  if (frozen.schemaVersion !== 1 || anchor.schemaVersion !== 1 || frozen.pageId === '00000000-0000-0000-0000-000000000000'
    || frozen.pageRevision < 0n || frozen.pageRevision > 9_007_199_254_740_991n || source.resourceId !== frozen.pageId
    || anchor.pageId !== frozen.pageId || anchor.pageRevision !== frozen.pageRevision || source.sourceId !== `note:${hash(identity)}`
    || source.revision !== `revision:${frozen.pageRevision}:sha256:${hash(source.text)}`
    || anchor.blockId !== null && (frozen.blocks.length !== 1 || frozen.blocks[0]?.id !== anchor.blockId)) fail('source identity mismatch');
  return [frozen, anchor];
}
export function previewFrozen(frozen: FrozenNote, edits: readonly InlineRewrite[]): BlockRewritePreview[] {
  if (edits.length === 0 || edits.length > 32) fail('invalid edit budget');
  const document: NoteDocument = {title: null, schemaVersion: 1n, pageId: frozen.pageId, blocks: structuredClone(frozen.blocks)};
  try {validateDocument(document);} catch {fail('invalid source document');}
  const seen = new Set<string>(), result: BlockRewritePreview[] = [];
  for (const edit of edits) {
    if (seen.has(edit.blockId)) fail('duplicate block edit'); seen.add(edit.blockId);
    const block = findMut(document.blocks, edit.blockId); if (block === undefined) fail('block outside source');
    if (!['paragraph', 'heading', 'bulletListItem', 'numberedListItem', 'checkListItem', 'quote', 'codeBlock'].includes(block.type)) fail('block is not rewritable inline text');
    const before = references(block.content), after = references(edit.content);
    if (before.length !== after.length || before.some((value, index) => value !== after[index])) fail('rewrite must preserve references');
    if (jsonValueEqual(block.content, edit.content)) fail('rewrite has no change');
    result.push({blockId: block.id, before: structuredClone(block.content), after: structuredClone(edit.content)});
    Object.assign(block, {content: structuredClone(edit.content)});
  }
  try {validateDocument(document);} catch {fail('invalid replacement document');} return result;
}
export function findMut(blocks: readonly NoteDocumentBlock[], id: string): NoteDocumentBlock | undefined {
  for (const block of blocks) {if (block.id === id) return block; const nested = findMut(block.children, id); if (nested !== undefined) return nested;} return undefined;
}
function optionalKeys(value: JsonValue, required: readonly string[], optional: readonly string[]): void {
  if (!isJsonObject(value)) fail('expected object');
  if (required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail('unknown or missing inline field');
}
function keys(value: JsonValue, expected: readonly string[]): void {optionalKeys(value, expected, []);}
function array(value: JsonValue | undefined, message: string): readonly JsonValue[] {if (!Array.isArray(value)) return fail(message); return value;}
function textPart(value: JsonValue): void {optionalKeys(value, ['type', 'text', 'styles'], ['textColor', 'backgroundColor']);}
function references(content: JsonValue): string[] {
  keys(content, ['kind', 'items']); if (jsonText(content, 'kind') !== 'inline') fail('expected inline content');
  const result: string[] = [];
  for (const item of array(jsonField(content, 'items'), 'expected inline items')) {
    switch (jsonText(item, 'type')) {
      case 'text': textPart(item); break;
      case 'inlineFormula': keys(item, ['type', 'source']); break;
      case 'link': keys(item, ['type', 'href', 'content']); for (const part of array(jsonField(item, 'content'), 'expected link text')) textPart(part); result.push(jsonString(['link', jsonField(item, 'href') ?? null])); break;
      case 'mention': optionalKeys(item, ['type', 'targetKind', 'targetId', 'labelSnapshot'], ['content']);
        if (jsonField(item, 'content') !== undefined) for (const part of array(jsonField(item, 'content'), 'expected mention text')) textPart(part);
        result.push(jsonString(['mention', jsonField(item, 'targetKind') ?? null, jsonField(item, 'targetId') ?? null])); break;
      case 'inlineExtension': keys(item, ['type', 'extensionId', 'extensionLabel', 'payloadJson', 'fallbackText']);
        result.push(jsonString(['inlineExtension', jsonField(item, 'extensionId') ?? null, jsonField(item, 'extensionLabel') ?? null, jsonField(item, 'payloadJson') ?? null, jsonField(item, 'fallbackText') ?? null])); break;
      default: fail('unsupported inline item');
    }
  }
  return result.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}
