/** Complete original composite-font CMap parsing and split/CID mapping (MIT). */
type Token = {kind: 'Hex'; value: Uint8Array} | {kind: 'Num'; value: number} | {kind: 'Name' | 'Kw'; value: string};
const be = (bytes: Uint8Array): number => bytes.subarray(0, 4).reduce((value, byte) => ((value << 8) | byte) >>> 0, 0);
const u32 = (value: number): number => Number.isNaN(value) || value < 0 ? 0 : value >= 0xffff_ffff ? 0xffff_ffff : Math.trunc(value);
const white = (value: number): boolean => [9, 10, 11, 12, 13, 32].includes(value);
const delim = (value: number): boolean => [47, 60, 62, 91, 93, 40, 41, 123, 125, 37].includes(value);
function tokenize(data: Uint8Array): Token[] {
  const out: Token[] = []; let index = 0;
  while (index < data.length) {
    const current = data[index]!;
    if (current === 37) {while (index < data.length && data[index] !== 10 && data[index] !== 13) index++;}
    else if (current === 60) {
      if (data[index + 1] === 60) {index += 2; continue;}
      const found = data.indexOf(62, index), end = found < 0 ? data.length : found, bytes: number[] = []; let high: number | null = null;
      for (const byte of data.subarray(index + 1, end)) {
        const value = byte >= 48 && byte <= 57 ? byte - 48 : byte >= 97 && byte <= 102 ? byte - 97 + 10 : byte >= 65 && byte <= 70 ? byte - 65 + 10 : null;
        if (value === null) continue;
        if (high === null) high = value; else {bytes.push((high << 4) | value); high = null;}
      }
      if (high !== null) bytes.push(high << 4); out.push({kind: 'Hex', value: Uint8Array.from(bytes)}); index = end + 1;
    } else if (current === 47) {
      const start = ++index; while (index < data.length && !white(data[index]!) && !delim(data[index]!)) index++;
      out.push({kind: 'Name', value: new TextDecoder().decode(data.subarray(start, index))});
    } else if ([91, 93, 123, 125, 62, 40, 41].includes(current) || white(current)) index++;
    else {
      const start = index; while (index < data.length && !white(data[index]!) && !delim(data[index]!)) index++;
      const value = new TextDecoder().decode(data.subarray(start, index));
      const numeric = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u.test(value);
      if (numeric) out.push({kind: 'Num', value: Number(value)});
      else if (/^[+-]?(?:inf(?:inity)?|nan)$/iu.test(value)) out.push({kind: 'Num', value: /nan/iu.test(value) ? NaN : value.startsWith('-') ? -Infinity : Infinity});
      else out.push({kind: 'Kw', value});
    }
  }
  return out;
}
export class CMap {
  private codespace: [number, number, number][] = [];
  private readonly single = new Map<number, number>();
  private readonly ranges: [number, number, number][] = [];
  identity = false; unicodeCodes = false; vertical = false;
  static identityH(): CMap {const map = new CMap(); map.codespace = [[2, 0, 0xffff]]; map.identity = true; return map;}
  static predefined(name: Uint8Array): CMap {
    const text = new TextDecoder().decode(name), map = this.identityH(); map.vertical = text.endsWith('-V');
    if (text.startsWith('Identity')) return map;
    map.identity = false; map.unicodeCodes = text.includes('UCS2') || text.includes('UTF16'); return map;
  }
  static parse(bytes: Uint8Array): CMap {
    const map = new CMap(), tokens = tokenize(bytes); let index = 0;
    while (index < tokens.length) {
      const token = tokens[index];
      if (token?.kind !== 'Kw') {index++; continue;}
      switch (token.value) {
        case 'begincodespacerange': {
          index++;
          while (index + 1 < tokens.length) {const lo = tokens[index], hi = tokens[index + 1]; if (lo?.kind !== 'Hex' || hi?.kind !== 'Hex') break; map.codespace.push([Math.max(1, Math.min(lo.value.length, 4)), be(lo.value), be(hi.value)]); index += 2;}
          break;
        }
        case 'begincidrange': {
          index++;
          while (index + 2 < tokens.length) {
            const lo = tokens[index], hi = tokens[index + 1], cid = tokens[index + 2]; if (lo?.kind !== 'Hex' || hi?.kind !== 'Hex' || cid?.kind !== 'Num') break;
            map.ranges.push([be(lo.value), be(hi.value), u32(cid.value)]);
            if (map.codespace.length === 0) map.codespace.push([Math.max(1, Math.min(lo.value.length, 4)), 0, 0xffff_ffff]); index += 3;
          }
          break;
        }
        case 'begincidchar': {
          index++;
          while (index + 1 < tokens.length) {
            const code = tokens[index], cid = tokens[index + 1]; if (code?.kind !== 'Hex' || cid?.kind !== 'Num') break;
            map.single.set(be(code.value), u32(cid.value)); if (map.codespace.length === 0) map.codespace.push([Math.max(1, Math.min(code.value.length, 4)), 0, 0xffff_ffff]); index += 2;
          }
          break;
        }
        case 'usecmap': {const previous = tokens[index - 1]; if (previous?.kind === 'Name' && previous.value.startsWith('Identity')) {map.identity = map.single.size === 0 && map.ranges.length === 0; if (map.codespace.length === 0) map.codespace.push([2, 0, 0xffff]);} index++; break;}
        case 'def': {const name = tokens[index - 2], value = tokens[index - 1]; if (name?.kind === 'Name' && value?.kind === 'Num' && name.value === 'WMode' && value.value === 1) map.vertical = true; index++; break;}
        default: index++;
      }
    }
    if (map.codespace.length === 0) map.codespace.push([2, 0, 0xffff]); map.codespace.sort((a, b) => a[0] - b[0]); return map;
  }
  split(bytes: Uint8Array): [number, number][] {
    const output: [number, number][] = []; let index = 0;
    while (index < bytes.length) {
      let taken: [number, number] | null = null;
      for (const [length, lo, hi] of this.codespace) {if (index + length > bytes.length) continue; const code = be(bytes.subarray(index, index + length)); if (code >= lo && code <= hi) {taken = [code, length]; break;}}
      if (taken === null) {const length = Math.min(this.codespace[0]?.[0] ?? 1, bytes.length - index); taken = [be(bytes.subarray(index, index + length)), length];}
      output.push(taken); index += taken[1];
    }
    return output;
  }
  cid(code: number): number {
    if (this.identity) return code;
    const single = this.single.get(code); if (single !== undefined) return single;
    for (const [lo, hi, cid] of this.ranges) if (code >= lo && code <= hi) return (cid + code - lo) >>> 0;
    return this.single.size === 0 && this.ranges.length === 0 ? code : 0;
  }
}
