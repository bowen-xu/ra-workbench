import { parseDocument } from 'yaml';
import { parseEvents } from './commonmark.mts';
import type { Event, Tag } from './commonmark.mts';
import { bytes, trim, validateView } from './shared.mts';
import type { JsonValue, MutableBlock, MutableDocument } from './shared.mts';
import { preprocess } from './parse/extensions.mts';
import type { Extension, Extensions } from './parse/extensions.mts';
import * as inline from './parse/inline.mts';
import { block, container, text } from './parse/model.mts';
import * as special from './parse/special.mts';

const isStart = (event: Event | undefined, tag: Tag): boolean => event?.kind === 'start' && event.tag === tag;
const isEnd = (event: Event | undefined, tag: Tag): boolean => event?.kind === 'end' && event.tag === tag;

export function parse(pageId: string, source: string): readonly [string, MutableDocument] {
  if (bytes(source) > 8 * 1024 * 1024) throw new Error('note view exceeds 8 MiB');
  if (!source.startsWith('---\n')) throw new Error('missing note title frontmatter');
  const rest = source.slice(4), end = rest.indexOf('\n---\n');
  if (end < 0) throw new Error('invalid note title frontmatter');
  if (bytes(rest.slice(0, end)) > 4096) throw new Error('note title frontmatter exceeds 4 KiB');
  const header = parseDocument(rest.slice(0, end), { uniqueKeys: true });
  if (header.errors.length) throw new Error(header.errors.map(error => error.message).join('\n'));
  const value: unknown = header.toJS();
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid note title frontmatter');
  const fields = Object.entries(value); if (fields.length !== 1 || fields[0]?.[0] !== 'title' || typeof fields[0][1] !== 'string') throw new Error('invalid note title frontmatter');
  const title = fields[0][1]; if (!trim(title) || [...title].length > 240) throw new Error('invalid note title');
  const document: MutableDocument = { title: null, schemaVersion: 1n, pageId, blocks: parseBlocks(rest.slice(end + 5), 0) };
  validateView(document); return [title, document];
}

export function parseBlocks(source: string, depth: number): MutableBlock[] {
  if (depth > 64) throw new Error('note depth limit');
  const [input, xmls] = preprocess(source), events = parseEvents(input), result: MutableBlock[] = []; let position = 0;
  while (position < events.length) {
    const event = events[position];
    if (event?.kind === 'start' && (event.tag === 'paragraph' || event.tag === 'heading')) {
      const heading = event.tag === 'heading' ? event.level : undefined, end = event.tag; const begin = ++position;
      while (position < events.length && !isEnd(events[position], end)) position++;
      const parts = events.slice(begin, position), single = parts[0];
      if (parts.length === 1 && single?.kind === 'displayMath') { result.push(block('formulaBlock', { kind: 'formula', source: trim(single.value) }, {})); position++; continue; }
      if (parts.length === 1 && single?.kind === 'text') { const extension = xmls.get(single.value); if (extension && applyExtension(extension, result, depth)) { position++; continue; } }
      result.push(block(heading === undefined ? 'paragraph' : 'heading', container(inline.events(parts, xmls, depth)), heading === undefined ? {} : { level: heading }));
    } else if (event?.kind === 'start' && event.tag === 'codeBlock') {
      let body = ''; position++;
      while (position < events.length && !isEnd(events[position], 'codeBlock')) { const part = events[position]; if (part?.kind === 'text') body += part.value; position++; }
      if (body.endsWith('\n')) body = body.slice(0, -1);
      result.push(block('codeBlock', container([text(body, [])]), { language: event.language ?? '' }));
    } else if (event?.kind === 'displayMath') result.push(block('formulaBlock', { kind: 'formula', source: event.value }, {}));
    else if (event?.kind === 'rule') result.push(block('divider', { kind: 'none' }, {}));
    else if (event?.kind === 'start' && event.tag === 'list') {
      const begin = position + 1; position = matchingEnd(events, position, 'list'); result.push(...list(events.slice(begin, position), xmls, event.ordered === true, depth));
    } else if (event?.kind === 'start' && event.tag === 'blockQuote') {
      const begin = position + 1; position = matchingEnd(events, position, 'blockQuote'); result.push(block('quote', container(inline.events(events.slice(begin, position), xmls, depth)), {}));
    } else if (event?.kind === 'start' && event.tag === 'table') {
      position++; const rows: JsonValue[][] = []; let row: JsonValue[] = [];
      while (position < events.length && !isEnd(events[position], 'table')) {
        if (isStart(events[position], 'tableCell')) {
          const begin = ++position; while (position < events.length && !isEnd(events[position], 'tableCell')) position++;
          row.push(container(inline.events(events.slice(begin, position), xmls, depth)));
        } else if (isEnd(events[position], 'tableRow') || isEnd(events[position], 'tableHead')) { rows.push(row); row = []; }
        position++;
      }
      result.push(block('table', { kind: 'table', rows }, {}));
    } else if (event?.kind === 'text') {
      const extension = xmls.get(event.value); if (extension && !applyExtension(extension, result, depth)) throw new Error('inline extension outside paragraph');
    }
    position++;
  }
  return result;
}
function matchingEnd(events: readonly Event[], begin: number, tag: Tag): number {
  let nesting = 1, end = begin + 1;
  while (end < events.length) { if (isStart(events[end], tag)) nesting++; else if (isEnd(events[end], tag) && --nesting === 0) break; end++; }
  return end;
}
function list(events: readonly Event[], xmls: Extensions, ordered: boolean, depth: number): MutableBlock[] {
  const result: MutableBlock[] = []; let position = 0;
  while (position < events.length) {
    if (isStart(events[position], 'item')) {
      const begin = position + 1; position = matchingEnd(events, position, 'item'); const parts = events.slice(begin, position);
      const marker = parts.find(event => event.kind === 'taskListMarker'), checked = marker?.kind === 'taskListMarker' ? marker.checked : undefined;
      const nested = parts.findIndex(event => isStart(event, 'list'));
      const item = block(checked !== undefined ? 'checkListItem' : ordered ? 'numberedListItem' : 'bulletListItem',
        container(inline.events(parts.slice(0, nested < 0 ? parts.length : nested), xmls, depth)), checked === undefined ? {} : { checked });
      if (nested >= 0) {
        if (depth >= 64) throw new Error('list depth limit');
        const start = parts[nested], end = matchingEnd(parts, nested, 'list');
        if (end + 1 !== parts.length) throw new Error('complex list item requires children XML');
        item.children = list(parts.slice(nested + 1, end), xmls, start?.kind === 'start' && start.ordered === true, depth + 1);
      }
      result.push(item);
    }
    position++;
  }
  return result;
}
function applyExtension(extension: Extension, result: MutableBlock[], depth: number): boolean {
  if (extension.kind === 'xml') return special.apply(extension.element, result, depth, parseBlocks);
  if (!extension.display) return false;
  result.push(block('formulaBlock', { kind: 'formula', source: extension.source }, {})); return true;
}
