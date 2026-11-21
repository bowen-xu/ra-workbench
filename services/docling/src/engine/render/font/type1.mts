/** Original Type-1 program parser, eexec/charstring decryption and interpreter. */
import * as tinySkia from 'tiny-skia';
import { STANDARD, lookup } from './encodings.mts';
import type { GlyphPath } from './types.mts';

const EEXEC_R = 55665;
const CHARSTRING_R = 4330;
const white = (b: number): boolean => [9, 10, 12, 13, 32].includes(b);
const utf8 = (b: Uint8Array): string | null => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return null; } };
const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);
function i64(s: string): bigint | null {
  if (!/^[+-]?[0-9]+$/.test(s)) return null;
  const n = BigInt(s); return n < -(1n << 63n) || n >= (1n << 63n) ? null : n;
}
function float(s: string): number | null {
  if (/^[+-]?(?:inf(?:inity)?|nan)$/i.test(s)) return /nan/i.test(s) ? NaN : s.startsWith('-') ? -Infinity : Infinity;
  return /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(s) ? Number(s) : null;
}
function decrypt(data: Uint8Array, r: number, skip: number): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const c = data[i]!; out[i] = c ^ (r >> 8);
    r = (Math.imul((c + r) & 0xffff, 52845) + 22719) & 0xffff;
  }
  return out.length > skip ? out.slice(skip) : new Uint8Array();
}
function isHex(b: number): boolean { return (b >= 48 && b <= 57) || (b >= 65 && b <= 70) || (b >= 97 && b <= 102); }
function unwrapPfb(data: Uint8Array): Uint8Array {
  if (data.length < 6 || data[0] !== 0x80) return data.slice();
  const out: number[] = []; let pos = 0;
  while (pos + 6 <= data.length && data[pos] === 0x80) {
    if (data[pos + 1] === 3) break;
    const len = new DataView(data.buffer, data.byteOffset + pos + 2, 4).getUint32(0, true);
    pos += 6; const end = Math.min(pos + len, data.length);
    for (const b of data.subarray(pos, end)) out.push(b);
    pos = end;
  }
  return Uint8Array.from(out);
}

export class Type1Font {
  constructor(readonly charstrings: Map<string, Uint8Array>, readonly subrs: Uint8Array[],
    readonly encoding: Map<number, string>, readonly fontMatrix: readonly [number, number, number, number, number, number]) {}

  static parse(raw: Uint8Array): Type1Font | null {
    const data = unwrapPfb(raw), eexec = find(data, ascii('eexec'));
    if (eexec === null) return null;
    const clear = data.subarray(0, eexec); let pos = eexec + 5;
    while (pos < data.length && [13, 10, 32, 9].includes(data[pos]!)) pos++;
    const encPart = data.subarray(pos); let bin: Uint8Array;
    if (encPart.length >= 4 && encPart.subarray(0, 4).every(isHex)) {
      const out: number[] = []; let hi: number | null = null;
      for (const b of encPart) {
        const v = b >= 48 && b <= 57 ? b - 48 : b >= 97 && b <= 102 ? b - 97 + 10 : b >= 65 && b <= 70 ? b - 65 + 10 : null;
        if (v === null) continue;
        if (hi === null) hi = v; else { out.push((hi << 4) | v); hi = null; }
      }
      bin = Uint8Array.from(out);
    } else bin = encPart.slice();
    const privateData = decrypt(bin, EEXEC_R, 4);
    const ivAt = find(privateData, ascii('/lenIV'));
    const iv = ivAt === null ? 4n : parseIntAfter(privateData, ivAt + 6) ?? 4n;
    const lenIv = Number(iv < 0n ? 0n : iv);
    const matrixAt = find(clear, ascii('/FontMatrix'));
    const fontMatrix = (matrixAt === null ? null : parseArray6(clear, matrixAt + 11)) ?? [0.001, 0, 0, 0.001, 0, 0];
    const encoding = new Map<number, string>();
    const encodingAt = find(clear, ascii('/Encoding'));
    if (encodingAt !== null) {
      const rest = clear.subarray(encodingAt + 9);
      if (find(rest.subarray(0, Math.min(40, rest.length)), ascii('StandardEncoding')) !== null) {
        for (const [c, n] of STANDARD) encoding.set(c, n);
      } else {
        const foundEnd = find(rest, ascii(' def'));
        const section = rest.subarray(0, foundEnd === null ? rest.length : foundEnd + 4); let i = 0;
        for (;;) {
          const d = find(section.subarray(i), ascii('dup ')); if (d === null) break;
          const at = i + d + 4, tokens: Uint8Array[] = []; let tokenStart = at;
          for (let p = at; p <= section.length && tokens.length < 3; p++) {
            if (p === section.length || white(section[p]!)) { if (p > tokenStart) tokens.push(section.subarray(tokenStart, p)); tokenStart = p + 1; }
          }
          if (tokens.length >= 2) {
            const numberText = utf8(tokens[0]!);
            if (numberText !== null && /^\+?[0-9]+$/.test(numberText) && tokens[1]![0] === 47) {
              const code = BigInt(numberText);
              if (code <= 255n) encoding.set(Number(code), new TextDecoder().decode(tokens[1]!.subarray(1)));
            }
          }
          i = at;
        }
      }
    }
    const subrs = parseSubrs(privateData, lenIv), chars = parseCharstrings(privateData, lenIv);
    return chars === null ? null : new Type1Font(chars, subrs, encoding, fontMatrix);
  }
  hasGlyph(name: string): boolean { return this.charstrings.has(name); }
  glyphNames(): IterableIterator<string> { return this.charstrings.keys(); }
  glyph(name: string): GlyphPath | null {
    const cs = this.charstrings.get(name); if (cs === undefined) return null;
    const st = new Interp(this); st.run(cs); st.close();
    return { path: st.path.finish(), advance: st.width };
  }
  glyphRaw(name: string): RawGlyph | null {
    const cs = this.charstrings.get(name); if (cs === undefined) return null;
    const st = new Interp(this); st.depth = 1; st.run(cs); st.close();
    const path = st.path.finish(); return path === null ? null : { path, sbx: st.sbx };
  }
}

function find(hay: Uint8Array, needle: Uint8Array): number | null {
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((b, k) => hay[i + k] === b)) return i;
  return null;
}
function parseIntAfter(data: Uint8Array, pos: number): bigint | null {
  const s = data.subarray(pos, Math.min(data.length, pos + 32)); let start = 0;
  while (start < s.length && white(s[start]!)) start++;
  let end = start; while (end < s.length && !white(s[end]!)) end++;
  const token = utf8(s.subarray(start, end)); return token === null ? null : i64(token);
}
function parseArray6(data: Uint8Array, pos: number): [number, number, number, number, number, number] | null {
  const foundOpen = find(data.subarray(pos), ascii('[')); if (foundOpen === null) return null;
  const open = pos + foundOpen, foundClose = find(data.subarray(open), ascii(']')); if (foundClose === null) return null;
  const text = utf8(data.subarray(open + 1, open + foundClose)); if (text === null) return null;
  const vals = text.split(/\p{White_Space}+/u).filter(s => s !== '').map(float).filter(v => v !== null);
  return vals.length !== 6 ? null : [vals[0]!, vals[1]!, vals[2]!, vals[3]!, vals[4]!, vals[5]!];
}
function parseSubrs(privateData: Uint8Array, lenIv: number): Uint8Array[] {
  const out: Uint8Array[] = [], p = find(privateData, ascii('/Subrs')); if (p === null) return out;
  const n = parseIntAfter(privateData, p + 6) ?? 0n, count = Number(n < 0n ? 0n : n > 65536n ? 65536n : n);
  for (let i = 0; i < count; i++) out.push(new Uint8Array());
  let pos = p + 6;
  for (let i = 0; i < count; i++) {
    const d = find(privateData.subarray(pos), ascii('dup ')); if (d === null) break;
    const first = readInt(privateData, pos + d + 4); if (first === null) break;
    const second = readInt(privateData, first[1]); if (second === null) break;
    const tokEnd = skipToken(privateData, second[1]); if (tokEnd === null) break;
    const start = tokEnd + 1, end = start + Number(second[0] < 0n ? 0n : second[0]);
    if (end > privateData.length) break;
    if (first[0] >= 0n && first[0] < BigInt(count)) out[Number(first[0])] = decrypt(privateData.subarray(start, end), CHARSTRING_R, lenIv);
    pos = end;
  }
  return out;
}
function parseCharstrings(privateData: Uint8Array, lenIv: number): Map<string, Uint8Array> | null {
  const p = find(privateData, ascii('/CharStrings')); if (p === null) return null;
  const map = new Map<string, Uint8Array>(), begin = find(privateData.subarray(p + 12), ascii('begin'));
  let pos = p + 12 + (begin === null ? 0 : begin + 5);
  for (;;) {
    const slash = privateData.subarray(pos).indexOf(47); if (slash < 0) break;
    const nameStart = pos + slash + 1, tail = privateData.subarray(nameStart);
    const foundEnd = tail.findIndex(b => white(b) || b === 123 || b === 40);
    const nameEnd = nameStart + Math.max(0, foundEnd);
    if (nameEnd === nameStart) { pos = nameStart; continue; }
    const name = new TextDecoder().decode(privateData.subarray(nameStart, nameEnd));
    const parsed = readInt(privateData, nameEnd);
    if (parsed === null) {
      if (find(privateData.subarray(pos, pos + slash), ascii('end')) !== null) break;
      pos = nameEnd;
      if (map.size > 0 && find(privateData.subarray(nameEnd, Math.min(nameEnd + 8, privateData.length)), ascii('end')) !== null) break;
      continue;
    }
    const tokEnd = skipToken(privateData, parsed[1]); if (tokEnd === null) break;
    const start = tokEnd + 1, end = start + Number(parsed[0] < 0n ? 0n : parsed[0]);
    if (end > privateData.length) break;
    map.set(name, decrypt(privateData.subarray(start, end), CHARSTRING_R, lenIv));
    pos = end; if (map.size > 70_000) break;
  }
  return map.size === 0 ? null : map;
}
function readInt(data: Uint8Array, pos: number): [bigint, number] | null {
  while (pos < data.length && white(data[pos]!)) pos++;
  const start = pos;
  while (pos < data.length && ((data[pos]! >= 48 && data[pos]! <= 57) || (pos === start && data[pos] === 45))) pos++;
  if (pos === start) return null;
  const text = utf8(data.subarray(start, pos)), value = text === null ? null : i64(text);
  return value === null ? null : [value, pos];
}
function skipToken(data: Uint8Array, pos: number): number | null {
  while (pos < data.length && white(data[pos]!)) pos++;
  const start = pos; while (pos < data.length && !white(data[pos]!)) pos++;
  return pos === start ? null : pos;
}

interface RawGlyph { path: tinySkia.Path; sbx: number }
class Interp {
  readonly path = new tinySkia.PathBuilder();
  readonly stack: number[] = [];
  psStack: number[] = [];
  x = 0; y = 0; width = 0; sbx = 0; sby = 0;
  flex: [number, number][] | null = null;
  open = false; depth = 0;
  constructor(readonly font: Type1Font) {}
  close(): void { if (this.open) { this.path.close(); this.open = false; } }
  moveTo(x: number, y: number): void { this.close(); this.path.moveTo(Math.fround(x), Math.fround(y)); this.open = true; }
  lineTo(x: number, y: number): void { if (!this.open) { this.path.moveTo(Math.fround(this.x), Math.fround(this.y)); this.open = true; } this.path.lineTo(Math.fround(x), Math.fround(y)); }
  curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void {
    if (!this.open) { this.path.moveTo(Math.fround(this.x), Math.fround(this.y)); this.open = true; }
    this.path.cubicTo(...[x1, y1, x2, y2, x3, y3].map(Math.fround));
  }
  run(cs: Uint8Array): boolean {
    if (this.depth > 30) return true;
    let i = 0;
    while (i < cs.length) {
      const v = cs[i++]!;
      if (v >= 32 && v <= 246) { this.stack.push(v - 139); continue; }
      if (v >= 247 && v <= 250) { this.stack.push((v - 247) * 256 + (cs[i++] ?? 0) + 108); continue; }
      if (v >= 251 && v <= 254) { this.stack.push(-(v - 251) * 256 - (cs[i++] ?? 0) - 108); continue; }
      if (v === 255) { if (i + 4 > cs.length) return true; this.stack.push(new DataView(cs.buffer, cs.byteOffset + i, 4).getInt32(0, false)); i += 4; continue; }
      switch (v) {
        case 13: if (this.stack.length >= 2) { this.sbx = this.stack[0]!; this.width = this.stack[1]!; this.x = this.sbx; this.y = 0; } this.stack.length = 0; break;
        case 9: this.close(); this.stack.length = 0; break;
        case 1: case 3: this.stack.length = 0; break;
        case 21: { const [dx, dy] = this.take2(); this.x += dx; this.y += dy; this.afterMove(); break; }
        case 22: this.x += this.take1(); this.afterMove(); break;
        case 4: this.y += this.take1(); this.afterMove(); break;
        case 5: { const [dx, dy] = this.take2(); this.x += dx; this.y += dy; this.lineTo(this.x, this.y); break; }
        case 6: this.x += this.take1(); this.lineTo(this.x, this.y); break;
        case 7: this.y += this.take1(); this.lineTo(this.x, this.y); break;
        case 8: if (this.stack.length >= 6) this.rrcurveto(this.stack[0]!, this.stack[1]!, this.stack[2]!, this.stack[3]!, this.stack[4]!, this.stack[5]!); this.stack.length = 0; break;
        case 30: if (this.stack.length >= 4) this.rrcurveto(0, this.stack[0]!, this.stack[1]!, this.stack[2]!, this.stack[3]!, 0); this.stack.length = 0; break;
        case 31: if (this.stack.length >= 4) this.rrcurveto(this.stack[0]!, 0, this.stack[1]!, this.stack[2]!, 0, this.stack[3]!); this.stack.length = 0; break;
        case 10: {
          const n = this.stack.pop(); if (n === undefined) continue;
          const index = Math.trunc(n); if (index >= 0) { const sub = this.font.subrs[index]; if (sub !== undefined) { this.depth++; const done = this.run(sub.slice()); this.depth--; if (done) return true; } }
          break;
        }
        case 11: return false;
        case 14: this.close(); return true;
        case 12: {
          const v2 = cs[i++] ?? 0;
          switch (v2) {
            case 0: case 1: case 2: this.stack.length = 0; break;
            case 6:
              if (this.stack.length >= 5) { const s = this.stack.slice(); this.stack.length = 0; this.seac(s[0]!, s[1]!, s[2]!, Math.trunc(s[3]!), Math.trunc(s[4]!)); }
              return true;
            case 7: if (this.stack.length >= 4) { this.sbx = this.stack[0]!; this.sby = this.stack[1]!; this.width = this.stack[2]!; this.x = this.sbx; this.y = this.sby; } this.stack.length = 0; break;
            case 12: { const b = this.stack.pop() ?? 1, a = this.stack.pop() ?? 0; this.stack.push(b !== 0 ? a / b : 0); break; }
            case 16: this.callothersubr(); break;
            case 17: this.stack.push(this.psStack.pop() ?? 0); break;
            case 33: if (this.stack.length >= 2) { this.x = this.stack[0]!; this.y = this.stack[1]!; } this.stack.length = 0; break;
            default: this.stack.length = 0; break;
          }
          break;
        }
        default: this.stack.length = 0; break;
      }
    }
    return false;
  }
  take1(): number { const v = this.stack[0] ?? 0; this.stack.length = 0; return v; }
  take2(): [number, number] { const a = this.stack[0] ?? 0, b = this.stack[1] ?? 0; this.stack.length = 0; return [a, b]; }
  afterMove(): void { if (this.flex !== null) this.flex.push([this.x, this.y]); else this.moveTo(this.x, this.y); }
  rrcurveto(dx1: number, dy1: number, dx2: number, dy2: number, dx3: number, dy3: number): void {
    const x1 = this.x + dx1, y1 = this.y + dy1, x2 = x1 + dx2, y2 = y1 + dy2;
    this.x = x2 + dx3; this.y = y2 + dy3; this.curveTo(x1, y1, x2, y2, this.x, this.y);
  }
  callothersubr(): void {
    const othersubr = this.stack.pop(); if (othersubr === undefined) return;
    const count = this.stack.pop(); if (count === undefined) return;
    const n = Math.min(Number.isNaN(count) ? 0 : Math.max(0, Math.trunc(count)), this.stack.length);
    const args = this.stack.splice(this.stack.length - n);
    switch (Math.trunc(othersubr)) {
      case 1: this.flex = []; break;
      case 0: {
        const pts = this.flex; this.flex = null;
        if (pts !== null) {
          if (pts.length >= 7) {
            const p = pts.slice(1, 7);
            this.curveTo(p[0]![0], p[0]![1], p[1]![0], p[1]![1], p[2]![0], p[2]![1]);
            this.curveTo(p[3]![0], p[3]![1], p[4]![0], p[4]![1], p[5]![0], p[5]![1]);
            this.x = p[5]![0]; this.y = p[5]![1];
          } else { const last = pts.at(-1); if (last !== undefined) this.lineTo(last[0], last[1]); }
        }
        this.psStack = [this.y, this.x]; break;
      }
      case 2: break;
      case 3: this.psStack = [3]; break;
      default: this.psStack = args.reverse(); break;
    }
  }
  seac(asb: number, adx: number, ady: number, bchar: number, achar: number): void {
    const nameOf = (c: number): string | null => c < 0 || c > 255 ? null : lookup(STANDARD, c);
    const bname = nameOf(bchar), aname = nameOf(achar); if (bname === null || aname === null) return;
    const sbx = this.sbx, width = this.width;
    const base = this.font.glyph(bname)?.path; if (base != null) this.path.pushPath(base);
    const acc = this.font.glyphRaw(aname);
    if (acc !== null) { const dx = sbx - acc.sbx + adx - asb, p = acc.path.transform(tinySkia.Transform.fromTranslate(Math.fround(dx), Math.fround(ady))); if (p !== null) this.path.pushPath(p); }
    this.width = width; this.open = false;
  }
}
