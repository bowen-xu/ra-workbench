/** quick-xml's finite fragment/event boundary, adapted to an evented XML library. */
import { SaxesParser } from 'saxes';
import { DEFINITION } from './protocol.mts';
import { escape } from './render.mts';
export type Part = { kind: 'text'; value: string } | { kind: 'element'; value: Element };
export class Element {
  readonly content: Part[] = [];
  constructor(readonly name: string, readonly attrs: Map<string, string>) {}
  attr(key: string): string { return this.attrs.get(key) ?? ''; }
  text(): string { return this.content.map(part => { if (part.kind !== 'text') throw new Error('nested XML is not allowed here'); return part.value; }).join(''); }
}
function start(name: string, input: Record<string, string>): Element {
  const allowed = DEFINITION.tags[name]?.attributes; if (!allowed) throw new Error(`unknown XML tag: ${name}`);
  const attrs = new Map<string, string>();
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.includes(key)) throw new Error(`unknown ${name} attribute: ${key}`);
    if (attrs.has(key)) throw new Error('duplicate XML attribute'); attrs.set(key, value);
  }
  for (const key of ['color', 'background']) { const value = attrs.get(key); if (value !== undefined && !DEFINITION.colors.includes(value)) throw new Error('unsupported color'); }
  const align = attrs.get('align'); if (align !== undefined && !DEFINITION.alignments.includes(align)) throw new Error('unsupported alignment');
  return new Element(name, attrs);
}
export function fragment(input: string): readonly [Element, number] {
  const parser = new SaxesParser({ fragment: true, xmlns: false, position: true }), stack: Element[] = [];
  let result: Element | null = null;
  const outside = (message: string, value: string): void => { const owner = stack.at(-1); if (!owner) throw new Error(message); owner.content.push({ kind: 'text', value }); };
  const forbidden = (): never => { throw new Error('XML comments, declarations, DTD and incomplete fragments are not allowed'); };
  parser.on('error', error => { throw error; }); parser.on('comment', forbidden); parser.on('processinginstruction', forbidden); parser.on('xmldecl', forbidden); parser.on('doctype', forbidden);
  parser.on('opentag', tag => { stack.push(start(tag.name, tag.attributes)); if (!tag.isSelfClosing && stack.length > 64) throw new Error('XML depth limit'); });
  parser.on('text', value => outside('text outside XML', value)); parser.on('cdata', value => outside('CDATA outside XML', value));
  parser.on('closetag', () => {
    const element = stack.pop(); if (!element) throw new Error('unmatched XML close tag');
    const parent = stack.at(-1); if (parent) parent.content.push({ kind: 'element', value: element }); else result = element;
  });
  // Stop at the first root end, retaining the original UTF-8 byte-consumed contract.
  for (let cursor = 0; cursor < input.length; cursor++) { parser.write(input[cursor] ?? ''); if (result) return [result, Buffer.byteLength(input.slice(0, cursor + 1))]; }
  return forbidden();
}
export function inner(element: Element): string {
  return element.content.map(part => {
    if (part.kind === 'text') return part.value;
    const child = part.value, attrs = [...child.attrs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, value]) => ` ${name}="${escape(value)}"`).join('');
    return `<${child.name}${attrs}>${escape(inner(child))}</${child.name}>`;
  }).join('');
}
