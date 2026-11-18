/** Original render/prepass.rs inline images and Type3 lexer repair (MIT).
 * One byte scan: strings/comments/hex/dicts respected, unchanged input borrowed. */
import type {PdfDictionary, PdfDocument, PdfObject, PdfStream} from './objects.mts';
import {get2, getBool2, getInt2, name, resource} from './objects.mts';
import {ColorSpace} from './color.mts';
export interface Prepared {content: Uint8Array; inline: PdfStream[];}
const bytes = (value: string): Uint8Array => Buffer.from(value, 'latin1');
const spelling = (value: Uint8Array): string => Buffer.from(value).toString('latin1');
const isWhite = (value: number): boolean => [0, 9, 10, 12, 13, 32].includes(value);
const isDelim = (value: number): boolean => [40, 41, 60, 62, 91, 93, 123, 125, 47, 37].includes(value);
const isRegular = (value: number): boolean => !isWhite(value) && !isDelim(value);

function skipItem(content: Uint8Array, index: number): [number, Uint8Array | null] {
  const current = content[index];
  if (current === 37) {let end = index; while (end < content.length && content[end] !== 10 && content[end] !== 13) end++; return [end, null];}
  if (current === 40) {
    let depth = 0, end = index;
    while (end < content.length) {
      switch (content[end]) {
        case 92: end++; break;
        case 40: depth++; break;
        case 41: depth--; if (depth === 0) return [end + 1, null]; break;
      }
      end++;
    }
    return [content.length, null];
  }
  if (current === 60) {
    if (content[index + 1] === 60) return [index + 2, null];
    let end = index + 1; while (end < content.length && content[end] !== 62) end++;
    return [Math.min(end + 1, content.length), null];
  }
  if (current === 47) {let end = index + 1; while (end < content.length && isRegular(content[end]!)) end++; return [end, null];}
  if (current !== undefined && isDelim(current)) return [index + 1, null];
  let end = index; while (end < content.length && isRegular(content[end]!)) end++;
  return [end, content.subarray(index, end)];
}

function eiAt(content: Uint8Array, index: number): number | null {
  while (index < content.length && isWhite(content[index]!)) index++;
  if (content[index] !== 69 || content[index + 1] !== 73) return null;
  const end = index + 2;
  return end === content.length || isWhite(content[end]!) || isDelim(content[end]!) ? end : null;
}

function findEi(content: Uint8Array, start: number): [number, number] | null {
  for (let index = start; index + 1 < content.length; index++) {
    if (content[index] !== 69 || content[index + 1] !== 73 || index !== start && !isWhite(content[index - 1]!)
      || index + 2 !== content.length && !isWhite(content[index + 2]!) && !isDelim(content[index + 2]!)) continue;
    const tail = content.subarray(index + 2, Math.min(index + 34, content.length));
    if (!tail.every(value => isWhite(value) || value >= 0x20 && value < 0x7f)) continue;
    let end = index; while (end > start && isWhite(content[end - 1]!)) end--;
    return [end, index + 2];
  }
  return null;
}

function parseHeader(header: Uint8Array, document: PdfDocument): PdfDictionary | null {
  const source = Buffer.concat([bytes('<<'), header, bytes('>> X')]);
  const first = document.decodeContent(source)?.operations[0]?.operands[0];
  return first?.kind === 'dictionary' ? first.value : null;
}

function components(document: PdfDocument, dictionary: PdfDictionary, resources: PdfDictionary | null): number | null {
  if (getBool2(document, dictionary, 'ImageMask', 'IM') === true) return 1;
  let colour = get2(document, dictionary, 'ColorSpace', 'CS'); if (colour === null) return null;
  if (colour.kind === 'name') {
    const named = spelling(colour.value);
    if (['G', 'DeviceGray', 'CalGray', 'I', 'Indexed'].includes(named)) return 1;
    if (['RGB', 'DeviceRGB', 'CalRGB'].includes(named)) return 3;
    if (['CMYK', 'DeviceCMYK'].includes(named)) return 4;
    colour = resource(document, resources, 'ColorSpace', colour.value); if (colour === null) return null;
  }
  if (colour.kind === 'array') {const first = colour.value[0]; if (first?.kind === 'name' && ['I', 'Indexed'].includes(spelling(first.value))) return 1;}
  return ColorSpace.parse(document, colour, resources)?.components() ?? null;
}

export function prepare(content: Uint8Array, document: PdfDocument, resources: PdfDictionary | null): Prepared {
  let output: Uint8Array[] | null = null, copied = 0, index = 0;
  const inline: PdfStream[] = [];
  while (index < content.length) {
    if (isWhite(content[index]!)) {index++; continue;}
    const [next, token] = skipItem(content, index);
    if (token === null) {index = next; continue;}
    const text = spelling(token);
    if (text === 'd0' || text === 'd1') {
      output ??= []; output.push(content.subarray(copied, index), bytes(text === 'd0' ? 'dZero' : 'dOne')); copied = next; index = next;
    } else if (text === 'BI') {
      const headerStart = next; let cursor = next, delimiter: [number, number] | null = null;
      while (cursor < content.length) {
        if (isWhite(content[cursor]!)) {cursor++; continue;}
        const [end, item] = skipItem(content, cursor);
        if (item !== null && spelling(item) === 'ID') {delimiter = [cursor, end]; break;}
        cursor = end;
      }
      if (delimiter === null) {index = next; continue;}
      const [idStart, idEnd] = delimiter, dictionary = parseHeader(content.subarray(headerStart, idStart), document), dataStart = Math.min(idEnd + 1, content.length);
      let span: [number, number] | null = null;
      const explicitEnd = (length: bigint): [number, number] | null => {
        const end = BigInt(dataStart) + (length < 0n ? 0n : length);
        if (end > BigInt(content.length)) return null;
        const index = Number(end), terminator = eiAt(content, index);
        return terminator === null ? null : [index, terminator];
      };
      if (dictionary !== null) {
        const filtered = get2(document, dictionary, 'Filter', 'F') !== null, length = getInt2(document, dictionary, 'Length', 'L');
        if (length !== null) span = explicitEnd(length);
        if (span === null && !filtered) {
          const positive = (value: bigint, minimum: bigint): bigint => value < minimum ? minimum : value;
          const width = positive(getInt2(document, dictionary, 'Width', 'W') ?? 0n, 0n), height = positive(getInt2(document, dictionary, 'Height', 'H') ?? 0n, 0n);
          const bpc = getBool2(document, dictionary, 'ImageMask', 'IM') === true ? 1n : positive(getInt2(document, dictionary, 'BitsPerComponent', 'BPC') ?? 8n, 1n);
          const count = components(document, dictionary, resources);
          if (count !== null) span = explicitEnd((width * BigInt(count) * bpc + 7n) / 8n * height);
        }
      }
      span ??= findEi(content, dataStart);
      if (span === null) {index = content.length; continue;}
      const [dataEnd, eiEnd] = span;
      output ??= []; output.push(content.subarray(copied, index));
      if (dictionary !== null) {output.push(bytes(` /I${inline.length} BIX `)); inline.push({dict: dictionary, content: content.slice(dataStart, dataEnd)});}
      else output.push(bytes(' '));
      copied = eiEnd; index = eiEnd;
    } else index = next;
  }
  if (output !== null) output.push(content.subarray(copied));
  return {content: output === null ? content : Buffer.concat(output), inline};
}

export function inlineIndex(operand: PdfObject): number | null {
  const value = name(operand); if (value === null || value[0] !== 73) return null;
  let text: string;
  try {text = new TextDecoder('utf-8', {fatal: true}).decode(value.subarray(1));} catch {return null;}
  if (!/^\+?[0-9]+$/u.test(text)) return null;
  const index = BigInt(text); return index <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(index) : null;
}
