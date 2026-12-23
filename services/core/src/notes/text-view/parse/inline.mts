import { parseEvents } from '../commonmark.mts';
import type { Event } from '../commonmark.mts';
import { array, get, mergeTextItems, object, referenceId, string } from '../shared.mts';
import type { JsonValue } from '../shared.mts';
import { inner } from '../xml.mts';
import type { Element } from '../xml.mts';
import { preprocess } from './extensions.mts';
import type { Extensions } from './extensions.mts';
import { text } from './model.mts';

export function markdown(source: string, depth: number): JsonValue[] {
  if (depth > 64) throw new Error('inline depth limit'); const [input, xmls] = preprocess(source); return events(parseEvents(input), xmls, depth + 1);
}
export function events(input: readonly Event[], xmls: Extensions, depth: number): JsonValue[] {
  const result: JsonValue[] = [], styles: string[] = []; let link: { href: string; content: JsonValue[] } | null = null;
  for (const event of input) {
    const items: JsonValue[] = [];
    if (event.kind === 'start' || event.kind === 'end') {
      const style = event.tag === 'strong' ? 'bold' : event.tag === 'emphasis' ? 'italic' : event.tag === 'strikethrough' ? 'strike' : null;
      if (style) { if (event.kind === 'start') styles.push(style); else styles.pop(); }
      else if (event.tag === 'link' && event.kind === 'start') { if (link) throw new Error('nested links'); link = { href: event.href ?? '', content: [] }; }
      else if (event.tag === 'link' && event.kind === 'end') { if (!link) throw new Error('unmatched link'); result.push({ type: 'link', href: link.href, content: link.content }); link = null; }
      else if (event.tag === 'image' && event.kind === 'start') throw new Error('use image XML for note image blocks');
    } else if (event.kind === 'text') {
      let remaining = event.value;
      while (remaining) {
        const matches = [...xmls].flatMap(([token, extension]) => { const index = remaining.indexOf(token); return index < 0 ? [] : [{ index, token, extension }]; }).sort((a, b) => a.index - b.index || (a.token < b.token ? -1 : a.token > b.token ? 1 : 0));
        const matched = matches[0];
        if (matched) {
          if (matched.index > 0) items.push(text(remaining.slice(0, matched.index), styles));
          let extension: JsonValue[];
          if (matched.extension.kind === 'xml') extension = elementInline(matched.extension.element, depth + 1);
          else if (!matched.extension.display) extension = [{ type: 'inlineFormula', source: matched.extension.source }];
          else throw new Error('display formula must occupy its own paragraph');
          for (const item of extension) if (string(item, 'type') === 'text') { const marks = array(get(item, 'styles'), 'invalid marks'); for (const style of styles) if (!marks.includes(style)) marks.push(style); }
          items.push(...extension); remaining = remaining.slice(matched.index + matched.token.length);
        } else { items.push(text(remaining, styles)); break; }
      }
    } else if (event.kind === 'code') items.push(text(event.value, [...styles, 'code']));
    else if (event.kind === 'inlineMath') items.push({ type: 'inlineFormula', source: event.value });
    else if (event.kind === 'softBreak' || event.kind === 'hardBreak') items.push(text('\n', styles));
    else if (event.kind === 'html' || event.kind === 'inlineHtml') throw new Error('unparsed XML');
    if (link) { if (items.some(item => string(item, 'type') !== 'text')) throw new Error('links may contain only styled text'); link.content.push(...items); }
    else result.push(...items);
  }
  if (link) throw new Error('unclosed link'); return mergeTextItems(result);
}
function elementInline(element: Element, depth: number): JsonValue[] {
  if (depth > 64) throw new Error('inline depth limit');
  if (element.name === 'reference') {
    if (element.attr('display')) throw new Error('block reference inside paragraph');
    const kind = element.attr('kind'), id = referenceId(kind, element.attr('target')), content = markdown(inner(element), depth + 1);
    if (content.some(item => string(item, 'type') !== 'text')) throw new Error('reference labels contain only styled text');
    return [{ type: 'mention', targetKind: kind, targetId: id, labelSnapshot: content.map(item => string(item, 'text')).join(''), content }];
  }
  if (element.name === 'extension-token') {
    if (element.content.length) throw new Error('extension-token must be empty');
    const src = element.attr('src');
    if (!/^opaque:\/\/[0-9a-f]{64}$/u.test(src)) throw new Error('invalid opaque extension token');
    return [{
      type: 'inlineExtension',
      extensionId: 'opaque.pending',
      extensionLabel: '',
      payloadJson: '{}',
      fallbackText: element.attr('label'),
      opaqueHandle: src.slice('opaque://'.length),
    }];
  }
  if (['u', 'span', 'strong', 'em', 's'].includes(element.name)) {
    const content = markdown(inner(element), depth + 1);
    for (const item of content) {
      if (string(item, 'type') === 'link' || string(item, 'type') === 'mention') for (const target of array(get(item, 'content'), 'missing styled label')) applyStyle(target, element);
      else { if (string(item, 'type') !== 'text') throw new Error('style tags may wrap only text or labels'); applyStyle(item, element); }
    }
    return content;
  }
  throw new Error(`${element.name} is a block-only XML tag`);
}
function applyStyle(item: JsonValue, element: Element): void {
  if (string(item, 'type') !== 'text') throw new Error('invalid styled text');
  const style = ({ u: 'underline', strong: 'bold', em: 'italic', s: 'strike' } as Record<string, string>)[element.name];
  if (style) { const styles = array(get(item, 'styles'), 'missing styles'); if (!styles.includes(style)) styles.push(style); }
  for (const [attribute, key] of [['color', 'textColor'], ['background', 'backgroundColor']] as const) if (element.attr(attribute)) object(item)[key] = element.attr(attribute);
}
