import { createHash } from 'node:crypto';
import { address } from '@research-assistant/agent-core/text-patch';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { NoteDocumentBlockSerde } from '../model.mts';
import { knownBlock } from '../document-validation.mts';
import { array, get, mergeTextItems, opaqueInlineExtension, string } from './shared.mts';
import type { JsonValue, NoteDocument, NoteDocumentBlock } from './shared.mts';

export function escape(value: string): string { return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll('\t', '&#9;').replaceAll('\n', '&#10;').replaceAll('\r', '&#13;'); }
function markdown(value: string): string {
  let result = ''; const chars = Array.from(value);
  for (let index = 0; index < chars.length; index++) {
    const character = chars[index]; if (character === undefined) break;
    if (character === '\\' && (chars[index + 1] === '(' || chars[index + 1] === '[')) {
      result += '\\\\' + (chars[++index] === '(' ? '&#40;' : '&#91;');
    } else {
      if (['\n', '\r', '\t'].includes(character)) { result += `&#${character.codePointAt(0)};`; continue; }
      if ('\\`*_[]<>#$~|-.()+!=&'.includes(character)) result += '\\'; result += character;
    }
  }
  return result;
}
function cdata(value: string): string { return `<![CDATA[${value.replaceAll(']]>', ']]]]><![CDATA[>')}]]>`; }
export function inline(value: JsonValue | undefined): string {
  let result = '';
  for (const item of mergeTextItems(array(value, 'invalid inline items'))) {
    const type = string(item, 'type'), styles = get(item, 'styles');
    const code = type === 'text' && Array.isArray(styles) && styles.includes('code'); let text: string;
    switch (type) {
      case 'text': {
        const raw = string(item, 'text');
        if (code) {
          if (raw.includes('\n')) throw new Error('multiline inline code cannot be projected losslessly');
          const fence = '`'.repeat(longestRun(raw, '`') + 1); text = [...raw].every(value => value === ' ') ? `${fence}${raw}${fence}` : `${fence} ${raw} ${fence}`;
        } else text = markdown(raw);
        break;
      }
      case 'link': text = `[${inline(get(item, 'content'))}](<${escape(string(item, 'href'))}>)`; break;
      case 'inlineFormula': text = `\\(${string(item, 'source')}\\)`; break;
      case 'inlineExtension': {
        const { handle, label } = opaqueInlineExtension(item);
        text = `<extension-token src="opaque://${handle}" label="${escape(label)}"/>`; break;
      }
      case 'mention': {
        const content = get(item, 'content'), label = Array.isArray(content) ? inline(content) : markdown(string(item, 'labelSnapshot'));
        text = `<reference kind="${escape(string(item, 'targetKind'))}" target="${escape(address.reference(string(item, 'targetKind'), string(item, 'targetId')))}">${escape(label)}</reference>`; break;
      }
      default: throw new Error('unsupported inline type');
    }
    if (type === 'text') {
      text = boundaryWhitespace(text); const raw = string(item, 'text'), marks = array(styles, 'missing styles');
      const kinds = ['bold', 'italic', 'strike', 'underline', 'code'];
      const chars = Array.from(raw), alphanumeric = (value: string | undefined): boolean => value !== undefined && /[\p{Alphabetic}\p{Number}]/u.test(value);
      const explicit = kinds.filter(style => marks.includes(style)).length > 1 || !alphanumeric(chars[0]) || !alphanumeric(chars.at(-1));
      if (marks.some(style => typeof style !== 'string' || !kinds.includes(style))) throw new Error('unsupported style');
      for (const style of kinds) if (marks.includes(style)) {
        switch (style) {
          case 'bold': text = explicit ? `<strong>${escape(text)}</strong>` : `**${text}**`; break;
          case 'italic': text = explicit ? `<em>${escape(text)}</em>` : `*${text}*`; break;
          case 'strike': text = explicit ? `<s>${escape(text)}</s>` : `~~${text}~~`; break;
          case 'underline': text = `<u>${escape(text)}</u>`; break;
          case 'code': break;
          default: throw new Error('unsupported style');
        }
      }
      if (get(item, 'textColor') !== undefined || get(item, 'backgroundColor') !== undefined) {
        let attributes = '';
        for (const [key, name] of [['textColor', 'color'], ['backgroundColor', 'background']]) {
          const color = key === undefined ? undefined : get(item, key); if (typeof color === 'string') attributes += ` ${name}="${escape(color)}"`;
        }
        text = `<span${attributes}>${escape(text)}</span>`;
      }
    }
    result += text;
  }
  return boundaryWhitespace(result);
}
function boundaryWhitespace(value: string): string {
  const chars = Array.from(value); let start = 0, end = chars.length;
  while (start < chars.length && /\p{White_Space}/u.test(chars[start] ?? '')) start++;
  while (end > 0 && /\p{White_Space}/u.test(chars[end - 1] ?? '')) end--;
  return chars.map((character, index) => index < start || index >= end ? `&#${character.codePointAt(0)};` : character).join('');
}
function longestRun(text: string, character: string): number {
  let longest = 0, current = 0; for (const value of text) { if (value === character) longest = Math.max(longest, ++current); else current = 0; } return longest;
}
function ordinaryList(block: NoteDocumentBlock): boolean {
  let multiline = false; try { multiline = inline(get(block.content, 'items')).includes('\n'); } catch { /* Original is_ok_and: a failed projection does not establish multiline text. */ }
  return ['bulletListItem', 'numberedListItem', 'checkListItem'].includes(block.type) && !multiline
    && ['textColor', 'backgroundColor'].every(key => typeof get(block.props, key) !== 'string' || get(block.props, key) === 'default')
    && (typeof get(block.props, 'textAlignment') !== 'string' || get(block.props, 'textAlignment') === 'left') && block.children.every(ordinaryList);
}
function sha256(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
function rustLines(value: string): string[] { if (value === '') return []; const lines = value.split('\n'); if (lines.at(-1) === '') lines.pop(); return lines.map(line => line.endsWith('\r') ? line.slice(0, -1) : line); }
export function renderBlock(block: NoteDocumentBlock): string {
  if (!knownBlock(block.type)) return `<file src="opaque://${sha256(NoteDocumentBlockSerde.encode(block))}" name="${escape(block.type)}"/>`;
  const content = block.content; let text: string;
  switch (string(content, 'kind')) {
    case 'inline': {
      const body = inline(get(content, 'items'));
      switch (block.type) {
        case 'heading': { const level = get(block.props, 'level'); const size = typeof level === 'bigint' && level >= 0n ? Number(level) : typeof level === 'number' && Number.isSafeInteger(level) && level >= 0 ? level : 2; text = `${'#'.repeat(size)} ${body}`; break; }
        case 'toggleListItem': text = `<toggle>${cdata(body)}</toggle>`; break;
        case 'bulletListItem': text = `- ${body}`; break;
        case 'numberedListItem': text = `1. ${body}`; break;
        case 'checkListItem': text = `- [${get(block.props, 'checked') === true ? 'x' : ' '}] ${body}`; break;
        case 'quote': text = rustLines(body).map(line => `> ${line}`).join('\n'); break;
        case 'codeBlock': {
          const plain = array(get(content, 'items'), 'code content').map(item => string(item, 'text')).join(''), fence = '`'.repeat(Math.max(3, longestRun(plain, '`') + 1));
          text = `${fence}${string(block.props, 'language')}\n${plain}\n${fence}`; break;
        }
        default: text = body === '' ? '<span></span>' : body;
      }
      break;
    }
    case 'none': text = '---'; break;
    case 'formula': text = `\\[\n${string(content, 'source')}\n\\]`; break;
    case 'asset': text = `<${block.type === 'image' ? 'image' : 'file'} src="asset://${escape(string(content, 'assetId'))}" name="${escape(string(content, 'displayName'))}" mime="${escape(string(content, 'mimeType'))}" caption="${escape(string(content, 'caption'))}"/>`; break;
    case 'reference': {
      const kind = escape(string(content, 'targetKind')), target = escape(address.reference(string(content, 'targetKind'), string(content, 'targetId'))), label = escape(string(content, 'labelSnapshot'));
      text = block.type === 'childPage' ? `<child-page target="${target}" label="${label}"/>`
        : `<reference kind="${kind}" target="${target}" display="${block.type === 'readingNoteReference' ? 'reading-note' : 'block'}" label="${label}">${cdata(string(content, 'quoteSnapshot'))}</reference>`; break;
    }
    case 'table': {
      const rows = array(get(content, 'rows'), 'invalid table'), cells = rows.map(row => array(row, 'invalid row').map(cell => inline(get(cell, 'items')))), first = cells[0];
      if (first?.length && cells.every(row => row.length === first.length && row.every(cell => !cell.includes('\n')))) {
        const line = (row: string[]): string => `| ${row.join(' | ')} |`; text = [line(first), line(first.map(() => '---')), ...cells.slice(1).map(line)].join('\n');
      } else text = '<table>' + rows.map(row => '<tr>' + array(row, 'invalid row').map(cell => `<td>${cdata(inline(get(cell, 'items')))}</td>`).join('') + '</tr>').join('') + '</table>';
      break;
    }
    case 'unsupported': {
      const handle = get(block.props, 'opaqueHandle'); text = `<file src="opaque://${typeof handle === 'string' ? handle : sha256(encodeCanonicalJsonValue(content))}" name="${escape(string(content, 'originalType'))}"/>`; break;
    }
    // A plugin owns the target and Core cannot check it, so the authoring view
    // shows the reference as an opaque block: keep, move or remove it, never invent one.
    case 'embed': text = `<file src="opaque://${sha256(NoteDocumentBlockSerde.encode(block))}" name="embed"/>`; break;
    case 'extension': text = `<file src="opaque://${sha256(NoteDocumentBlockSerde.encode(block))}" name="extension"/>`; break;
    default: throw new Error('unknown block content');
  }
  let attributes = '';
  for (const [key, name] of [['textAlignment', 'align'], ['textColor', 'color'], ['backgroundColor', 'background']] as const) {
    const value = get(block.props, key); if (typeof value === 'string' && value !== 'default' && !(key === 'textAlignment' && value === 'left')) attributes += ` ${name}="${escape(value)}"`;
  }
  if (block.type === 'heading' && get(block.props, 'isToggleable') === true) attributes += ' toggle="true"';
  if (attributes) text += `\n\n<block-format${attributes}/>`;
  if (block.children.length && ordinaryList(block)) text += '\n' + rustLines(renderBlocks(block.children)).map(line => `    ${line}`).join('\n');
  else if (block.children.length) text += `\n\n<children>${cdata(renderBlocks(block.children))}</children>`;
  return text;
}
export function renderBlocks(blocks: readonly NoteDocumentBlock[]): string { return blocks.map(renderBlock).join('\n\n'); }
export function render(document: NoteDocument, title: string): string { return `---\ntitle: ${JSON.stringify(title)}\n---\n\n${renderBlocks(document.blocks)}\n`; }
