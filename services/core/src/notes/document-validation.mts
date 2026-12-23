import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original core/notes/document_validation.rs at c54f796. Validation never rewrites saved data.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {NoteDocument, NoteDocumentBlock} from './model.mts';
import {NoteDocumentBlockSerde} from './model.mts';
const MAX_DOCUMENT_BLOCKS = 20_000, MAX_DOCUMENT_DEPTH = 64, MAX_DOCUMENT_TEXT_BYTES = 8n * 1024n * 1024n,
  MAX_INLINE_ITEMS = 100_000, MAX_TABLE_CELLS = 10_000;
interface ValidationBudget {blockCount: number; inlineItemCount: number; tableCellCount: number; textBytes: bigint; externalAssetIds: boolean}
type JsonObject = {[key: string]: JsonValue};
const bytes = (value: string): bigint => BigInt(new TextEncoder().encode(value).length);
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
function invalid(message: string): never {throw new Error(message);}
function object(value: JsonValue, label: string): JsonObject {
  if (!isJsonObject(value)) return invalid(`${label} 必须是对象`); return value;
}
function text(record: JsonObject, key: string, label: string, maxBytes: bigint, budget: ValidationBudget): string {
  const value = record[key]; if (typeof value !== 'string') return invalid(`${label} 无效`);
  if (bytes(value) > maxBytes) return invalid(`${label} 过长`);
  budget.textBytes += bytes(value); if (budget.textBytes > MAX_DOCUMENT_TEXT_BYTES) return invalid('笔记文本总量超过安全限制'); return value;
}
function validateCaption(value: JsonValue | undefined, label: string): void {
  if (typeof value !== 'string') invalid(`${label} 无效`); if (value.length > 4000) invalid(`${label} 过长`);
}
function validTargetKind(value: string): boolean {return /^[a-z][a-z0-9_]{0,63}$/u.test(value);}
function validHref(value: string): boolean {
  if (value.startsWith('#')) return true;
  const split = value.indexOf(':'); if (split < 0) return false;
  const scheme = value.slice(0, split).replace(/[A-Z]/gu, value => value.toLowerCase()); return ['https', 'http', 'mailto', 'source'].includes(scheme);
}
function validateTextItem(item: JsonObject, budget: ValidationBudget): void {
  text(item, 'text', '文本', 2_000_000n, budget);
  const styles = item.styles;
  if (!Array.isArray(styles) || styles.some(style => typeof style !== 'string' || !['bold', 'italic', 'underline', 'strike', 'code'].includes(style))) invalid('文本样式无效');
  for (const key of ['textColor', 'backgroundColor']) if (Object.hasOwn(item, key)) {
    const color = item[key]; if (typeof color !== 'string' || !['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'].includes(color)) invalid('文本颜色无效');
  }
}
function validateInlineItem(value: JsonValue, budget: ValidationBudget): void {
  budget.inlineItemCount++; if (budget.inlineItemCount > MAX_INLINE_ITEMS) invalid('笔记行内内容超过安全限制');
  const item = object(value, '行内内容'), type = item.type; if (typeof type !== 'string') invalid('行内内容类型无效');
  switch (type) {
    case 'text': validateTextItem(item, budget); return;
    case 'link': {
      const href = text(item, 'href', '链接', 4096n, budget); if (!validHref(href)) invalid('链接协议不安全或不受支持');
      const content = item.content; if (!Array.isArray(content)) invalid('链接文本无效');
      for (const value of content) {const part = object(value, '链接文本'); if (part.type !== 'text') invalid('链接只能包含文本'); validateTextItem(part, budget);} return;
    }
    case 'inlineFormula': text(item, 'source', '行内公式', 32_768n, budget); return;
    case 'inlineExtension': {
      const extensionId = text(item, 'extensionId', '扩展标识', 64n, budget);
      if (!/^[a-z][a-z0-9_.-]{0,63}$/u.test(extensionId)) invalid('扩展标识无效');
      text(item, 'extensionLabel', '扩展标签', 240n, budget);
      text(item, 'payloadJson', '扩展数据', 32_768n, budget);
      text(item, 'fallbackText', '扩展文本', 2_000n, budget);
      return;
    }
    case 'mention': {
      const kind = text(item, 'targetKind', '提及目标类型', 32n, budget); if (!validTargetKind(kind)) invalid('提及目标类型无效');
      text(item, 'targetId', '提及目标', 128n, budget); text(item, 'labelSnapshot', '提及标签', 1000n, budget);
      if (Object.hasOwn(item, 'content')) {
        const content = item.content; if (!Array.isArray(content)) invalid('引用文本无效');
        for (const part of content) {
          if (!isJsonObject(part) || part.type !== 'text') invalid('引用名称只能包含文本');
          validateInlineItem(part, budget);
        }
      }
      return;
    }
    default: invalid('不支持的行内内容');
  }
}
function validateInlineContainer(value: JsonValue, budget: ValidationBudget): void {
  const content = object(value, '行内块内容'); if (content.kind !== 'inline' || !Array.isArray(content.items)) invalid('行内块内容无效');
  for (const item of content.items) validateInlineItem(item, budget);
}
function validateProps(value: JsonValue, budget: ValidationBudget): void {
  for (const [key, entry] of Object.entries(object(value, '块属性'))) {
    if (bytes(key) > 128n) invalid('块属性名称过长');
    if (typeof entry === 'string') {budget.textBytes += bytes(entry); if (budget.textBytes > MAX_DOCUMENT_TEXT_BYTES) invalid('笔记文本总量超过安全限制');}
    else if (typeof entry !== 'number' && typeof entry !== 'bigint' && typeof entry !== 'boolean') invalid('块属性值无效');
  }
}
const INLINE_BLOCKS = ['paragraph', 'heading', 'bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem', 'quote', 'codeBlock'];
function expectedKind(type: string): string | null {
  if (INLINE_BLOCKS.includes(type)) return 'inline';
  switch (type) {case 'divider': return 'none'; case 'table': return 'table'; case 'image': case 'file': return 'asset'; case 'formulaBlock': return 'formula';
    case 'childPage': case 'readingNoteReference': case 'researchObjectReference': return 'reference'; case 'unsupported': return 'unsupported';
    case 'embed': return 'embed'; case 'extensionBlock': return 'extension'; default: return null;}
}
function validateContent(block: NoteDocumentBlock, budget: ValidationBudget): void {
  const content = object(block.content, '块内容'), kind = content.kind;
  if (typeof kind !== 'string') invalid('块内容类型无效');
  const expected = expectedKind(block.type); if (expected === null) invalid(`不支持的笔记块类型：${block.type}`);
  if (kind !== expected) invalid(`笔记块 ${block.type} 的内容类型无效`);
  switch (kind) {
    case 'inline': validateInlineContainer(block.content, budget); return;
    case 'none': return;
    case 'formula': text(content, 'source', '公式', 32_768n, budget); return;
    case 'asset': {
      const id = text(content, 'assetId', '资产 ID', 128n, budget);
      if (!budget.externalAssetIds && !/^[A-Fa-f0-9]{64}$/u.test(id)) invalid('资产 ID 无效');
      text(content, 'displayName', '资产名称', 1000n, budget); text(content, 'mimeType', '资产 MIME', 255n, budget);
      validateCaption(content.caption, '资产说明'); text(content, 'caption', '资产说明', MAX_DOCUMENT_TEXT_BYTES, budget); return;
    }
    case 'reference': {
      const targetKind = text(content, 'targetKind', '引用目标类型', 32n, budget); if (!validTargetKind(targetKind)) invalid('引用目标类型无效');
      if (block.type === 'childPage' && targetKind !== 'note_page') invalid('子页面块只能指向笔记页面');
      text(content, 'targetId', '引用目标', 128n, budget); text(content, 'labelSnapshot', '引用标签', 1000n, budget); text(content, 'quoteSnapshot', '引用快照', 2_000_000n, budget); return;
    }
    case 'table': {
      for (const key of ['headerRows', 'headerCols']) if (Object.hasOwn(content, key)) {
        const count = content[key]; if (typeof count !== 'bigint' || count < 0n || count > 10_000n) invalid('表格表头数量无效');
      }
      const props = object(block.props, '块属性'); if (Object.hasOwn(props, 'caption')) validateCaption(props.caption, '表格说明');
      if (!Array.isArray(content.rows)) invalid('表格内容无效');
      for (const cells of content.rows) {
        if (!Array.isArray(cells)) invalid('表格行无效'); budget.tableCellCount += cells.length;
        if (budget.tableCellCount > MAX_TABLE_CELLS) invalid('表格单元格数量超过安全限制');
        for (const cell of cells) validateInlineContainer(cell, budget);
      }
      return;
    }
    case 'unsupported': text(content, 'originalType', '原始块类型', 256n, budget); text(content, 'rawJson', '原始块数据', 2_000_000n, budget); return;
    // The kind is a provider's own id. Its shape is the one the shared note
    // decoder accepts; the content itself stays with the provider.
    case 'embed': {
      const kind = text(content, 'embedKind', '嵌入内容类型', 64n, budget);
      if (!/^[a-z][a-z0-9_.-]{0,63}$/u.test(kind)) invalid('嵌入内容类型无效');
      text(content, 'targetId', '嵌入目标', 128n, budget); text(content, 'labelSnapshot', '嵌入标签', 1000n, budget); return;
    }
    case 'extension': {
      const extensionId = text(content, 'extensionId', '扩展标识', 64n, budget);
      if (!/^[a-z][a-z0-9_.-]{0,63}$/u.test(extensionId)) invalid('扩展标识无效');
      text(content, 'extensionLabel', '扩展标签', 240n, budget);
      text(content, 'payloadJson', '扩展数据', 65_536n, budget);
      text(content, 'fallbackText', '扩展文本', 8_000n, budget);
      return;
    }
    default: invalid('不支持的块内容');
  }
}
export function validateDocument(document: NoteDocument): void {validateWithBudget(document, false);}
export function validateDocumentWithExternalAssets(document: NoteDocument): void {validateWithBudget(document, true);}
function validateWithBudget(document: NoteDocument, externalAssetIds: boolean): void {
  if (document.title !== null && (document.title.length > 240 || /[\r\n]/u.test(document.title))) invalid('页面标题须为单行文本，且不超过 240 个 UTF-16 单位');
  if (document.schemaVersion !== 1n || trim(document.pageId) === '' || bytes(document.pageId) > 128n) invalid('不支持的笔记文档版本或页面 ID');
  const budget: ValidationBudget = {blockCount: 0, inlineItemCount: 0, tableCellCount: 0, textBytes: 0n, externalAssetIds}, ids = new Set<string>();
  const visit = (block: NoteDocumentBlock, depth: number): void => {
    budget.blockCount++; if (depth > MAX_DOCUMENT_DEPTH || budget.blockCount > MAX_DOCUMENT_BLOCKS) invalid('笔记结构超过安全限制');
    if (trim(block.id) === '' || bytes(block.id) > 128n || ids.has(block.id)) invalid('笔记块 ID 为空、过长或重复'); ids.add(block.id);
    validateProps(block.props, budget); validateContent(block, budget); for (const child of block.children) visit(child, depth + 1);
  };
  for (const block of document.blocks) visit(block, 1);
}
export function knownBlock(kind: string): boolean {return expectedKind(kind) !== null;}
/** Future blocks may move or be retained verbatim; an ordinary save cannot invent one. */
export function validatePreserving(document: NoteDocument, before: NoteDocument): void {
  const find = (blocks: readonly NoteDocumentBlock[], id: string): NoteDocumentBlock | null => {
    for (const block of blocks) {if (block.id === id) return block; const nested = find(block.children, id); if (nested !== null) return nested;} return null;
  };
  // Original serde_json::to_value keeps integer width and compares map entries independent of order.
  const jsonValue = (block: NoteDocumentBlock): JsonValue => writeShape(NoteDocumentBlockSerde.shape, block);
  const equal = (left: JsonValue, right: JsonValue): boolean => {
    if (left === right) return true;
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
    if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((entry, index) => equal(entry, right[index] ?? null));
    if (!isJsonObject(left) || !isJsonObject(right)) return false;
    const keys = Object.keys(left); return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(left[key] ?? null, right[key] ?? null));
  };
  const visit = (blocks: readonly NoteDocumentBlock[]): NoteDocumentBlock[] => blocks.map(block => {
    if (knownBlock(block.type)) return {...block, children: visit(block.children)};
    const prior = find(before.blocks, block.id); if (prior === null) invalid('invented future block');
    if (!equal(jsonValue(block), jsonValue(prior))) invalid('future blocks must be preserved verbatim');
    const rawJson = new TextDecoder().decode(NoteDocumentBlockSerde.encode(block));
    return {...block, type: 'unsupported', props: {}, content: {kind: 'unsupported', originalType: block.type, rawJson}, children: []};
  });
  validateDocument({...document, blocks: visit(document.blocks)});
}
