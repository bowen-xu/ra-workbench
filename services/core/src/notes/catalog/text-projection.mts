// Original text_projection.rs: derived text only, never canonical/HBS storage or authorization.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {NoteTextProjection, NoteCollation} from '@research-assistant/note-query';
import type {SqlFunctions} from '../../storage/sql-functions.mts';
import type {NoteDocument} from '../model.mts';
import {knownBlock, validateDocument} from '../document-validation.mts';
import {jsonParse, jsonField, jsonText} from '../sql-values.mts';
import {register as registerOrderKeys} from './order-keys.mts';
export interface ProjectionRuntime {readonly text: NoteTextProjection; readonly collation: NoteCollation; readonly ensureReady?: () => Promise<void>}
// Borrow the runtime already captured by this connection's scalar callbacks.
// Bootstrap retains its physical lifetime; queries cannot choose another key engine.
const registered = new WeakMap<SqlFunctions, ProjectionRuntime>();
export function projectionRuntimeFor(connection: SqlFunctions): ProjectionRuntime {
  const runtime = registered.get(connection); if (runtime === undefined) throw new Error('note_catalog_projection_runtime_missing'); return runtime;
}
interface Projection {readonly text: string; readonly foldedText: string; readonly firstLine: string; readonly errorCode: string | null; readonly cause: string | null}
const ProjectionSerde = defineSerde<Projection>({kind: 'struct', denyUnknown: false, fields: {
  text: {shape: {kind: 'string'}}, foldedText: {shape: {kind: 'string'}}, firstLine: {shape: {kind: 'string'}},
  errorCode: {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}, cause: {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
}});
const string = (value: JsonValue, key: string): string => jsonText(value, key) ?? '';
function array(value: JsonValue | undefined): readonly JsonValue[] {return Array.isArray(value) ? value : [];}
function textParts(value: JsonValue | undefined): string {return array(value).map(item => string(item, 'text')).join('');}
function inlineText(value: JsonValue): string {
  return array(jsonField(value, 'items')).map(item => {
    switch (jsonText(item, 'type')) {
      case 'text': return string(item, 'text'); case 'link': return textParts(jsonField(item, 'content')); case 'inlineFormula': return string(item, 'source');
      case 'inlineExtension': return string(item, 'fallbackText');
      case 'mention': return jsonField(item, 'content') !== undefined ? textParts(jsonField(item, 'content')) : string(item, 'labelSnapshot'); default: return '';
    }
  }).join('');
}
function blockText(value: JsonValue): string {
  switch (jsonText(value, 'kind')) {
    case 'inline': return inlineText(value); case 'formula': return string(value, 'source');
    case 'asset': return [string(value, 'displayName'), string(value, 'caption')].filter(part => part !== '').join(' ');
    case 'reference': return [string(value, 'labelSnapshot'), string(value, 'quoteSnapshot')].filter(part => part !== '').join(' ');
    case 'table': return array(jsonField(value, 'rows')).map(row => array(row).map(inlineText).join('\t')).filter(row => row !== '').join('\n');
    case 'unsupported': return `[不支持的块：${string(value, 'originalType')}]`;
    case 'embed': return string(value, 'labelSnapshot'); case 'extension': return string(value, 'fallbackText'); default: return '';
  }
}
/** The caller validates the canonical tree once; this projection reads no candidate or file. */
export function documentText(document: NoteDocument): string {
  const parts: string[] = [];
  const visit = (blocks: NoteDocument['blocks']): void => {for (const block of blocks) {const text = blockText(block.content); if (text !== '') parts.push(text); visit(block.children);}};
  visit(document.blocks); return parts.join('\n');
}
export function project(type: string, props: string, content: string, textRuntime: NoteTextProjection): Projection {
  let text: string;
  try {
    if (!knownBlock(type)) {if (Buffer.byteLength(type) > 256) throw new Error('原始块类型过长'); text = `[不支持的块：${type}]`;}
    else {
      let parsedProps: JsonValue, parsedContent: JsonValue;
      try {parsedProps = jsonParse(props);} catch {throw new Error('笔记块属性 JSON 无效');}
      try {parsedContent = jsonParse(content);} catch {throw new Error('笔记块内容 JSON 无效');}
      const document: NoteDocument = {title: null, schemaVersion: 1n, pageId: 'projection', blocks: [{id: 'projection', type, props: parsedProps, content: parsedContent, children: []}]};
      validateDocument(document); text = blockText(parsedContent);
    }
  } catch (cause) {return {text: '', foldedText: '', firstLine: '', errorCode: 'note_catalog_invalid_text', cause: cause instanceof Error ? cause.message : String(cause)};}
  return {text, foldedText: textRuntime.fold(text), firstLine: textRuntime.displayTitle(text, '', ''), errorCode: null, cause: null};
}
/** Original v1 names retain version identity. Composition must supply the real warmed query runtime. */
export function registerProjectionFunctions(connection: SqlFunctions, runtime: ProjectionRuntime = projectionRuntimeFor(connection)): void {
  const current = registered.get(connection);
  if (current !== undefined) {
    if (current !== runtime) throw new Error('note_catalog_projection_runtime_conflict');
    return;
  }
  registerOrderKeys(connection, runtime.collation); const flags = {deterministic: true, innocuous: true, directOnly: false};
  const text = (value: unknown): string => {if (typeof value !== 'string') throw new TypeError('SQL_TEXT_REQUIRED'); return value;};
  connection.function('ra_note_display_title_v1', flags, (body: unknown, quote: unknown, fallback: unknown) => runtime.text.displayTitle(text(body), text(quote), text(fallback)));
  connection.function('ra_note_fold_v1', flags, (value: unknown) => runtime.text.fold(text(value)));
  connection.function('ra_note_block_projection_v1', flags, (type: unknown, props: unknown, content: unknown) =>
    new TextDecoder().decode(ProjectionSerde.encode(project(text(type), text(props), text(content), runtime.text))));
  registered.set(connection, runtime);
}
