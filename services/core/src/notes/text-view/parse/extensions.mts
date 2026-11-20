import { randomUUID } from 'node:crypto';
import { parseEvents } from '../commonmark.mts';
import type { Range } from '../commonmark.mts';
import { fragment } from '../xml.mts';
import type { Element } from '../xml.mts';
export type Extension = { kind: 'xml'; element: Element } | { kind: 'math'; source: string; display: boolean };
export type Extensions = Map<string, Extension>;

export function preprocess(source: string): readonly [string, Extensions] {
  const protectedRanges: Range[] = [], textRanges: Range[] = [], xmlStarts = new Set<number>(); let codeStart: number | null = null;
  for (const event of parseEvents(source)) {
    if (event.kind === 'start' && event.tag === 'codeBlock') codeStart = event.range.start;
    else if (event.kind === 'end' && event.tag === 'codeBlock') { if (codeStart !== null) protectedRanges.push({ start: codeStart, end: event.range.end }); codeStart = null; }
    else if (event.kind === 'code' || event.kind === 'inlineMath' || event.kind === 'displayMath') protectedRanges.push(event.range);
    else if (event.kind === 'text') textRanges.push(event.range);
    else if (event.kind === 'html' || event.kind === 'inlineHtml') xmlStarts.add(event.range.start);
  }
  protectedRanges.sort((a, b) => a.start - b.start); const prefix = `RAEXT${randomUUID().replaceAll('-', '')}X`, extensions: Extensions = new Map();
  const bytes = Buffer.from(source), closes = closingPositions(bytes); let output = '', cursor = 0, copied = 0, protectedIndex = 0;
  while (cursor < bytes.length) {
    for(;;){const range=protectedRanges[protectedIndex];if(range===undefined||range.end>cursor)break;protectedIndex++;}
    const protectedRange = protectedRanges[protectedIndex]; if (protectedRange && protectedRange.start <= cursor && cursor < protectedRange.end) { cursor = protectedRange.end; continue; }
    let found: readonly [Extension, number] | null = null;
    if (xmlStarts.has(cursor)) { const [element, length] = fragment(bytes.subarray(cursor).toString('utf8')); found = [{ kind: 'xml', element }, cursor + length]; }
    else if (bytes[cursor] === 92 && cursor + 1 < bytes.length) {
      const display = bytes[cursor + 1] === 40 ? false : bytes[cursor + 1] === 91 ? true : null;
      const textRange = textRanges[partitionPoint(textRanges, range => range.end <= cursor + 1)];
      const inText = textRange !== undefined && textRange.start <= cursor + 1 && cursor + 1 < textRange.end;
      if (display !== null && inText) {
        const positions = closes[display ? 1 : 0], end = positions[partitionPoint(positions, end => end < cursor + 2)];
        if (end !== undefined) found = [{ kind: 'math', source: formulaSource(bytes.subarray(cursor + 2, end).toString('utf8'), display), display }, end + 2];
      } else { cursor += 2; continue; }
    }
    if (found) { const token = `${prefix}${extensions.size}TOKEN`; output += bytes.subarray(copied, cursor).toString('utf8') + token; extensions.set(token, found[0]); cursor = found[1]; copied = cursor; }
    else cursor++;
  }
  return [output + bytes.subarray(copied).toString('utf8'), extensions];
}
function partitionPoint<Value>(values: readonly Value[], predicate: (value: Value) => boolean): number {
  let begin = 0, end = values.length;
  while (begin < end) { const middle = Math.floor((begin + end) / 2), value = values[middle]; if (value !== undefined && predicate(value)) begin = middle + 1; else end = middle; }
  return begin;
}
function closingPositions(bytes: Uint8Array): [number[], number[]] {
  const positions: [number[], number[]] = [[], []]; let cursor = 0;
  while (cursor + 1 < bytes.length) {
    if (bytes[cursor] === 92) { if (bytes[cursor + 1] === 41) positions[0].push(cursor); else if (bytes[cursor + 1] === 93) positions[1].push(cursor); cursor += 2; }
    else cursor++;
  }
  return positions;
}
function formulaSource(source: string, display: boolean): string {
  if (!display) return source; return source.replace(/^\r?\n/u, '').replace(/\r?\n$/u, '');
}
