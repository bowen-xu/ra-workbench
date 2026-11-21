/** Original CFF Type-2 dotsection removal, including hint masks and subroutine contexts. */
type Target = { kind: 'Glyph' } | { kind: 'Global' } | { kind: 'Local'; fd: number };
type Flow = 'Continue' | 'End' | 'Fail';
type Dict = Map<number, number[]>;
const be16 = (d: Uint8Array, at: number): number | null => at < 0 || at + 2 > d.length ? null : (d[at]! << 8) | d[at + 1]!;
const be32 = (d: Uint8Array, at: number): number | null => at < 0 || at + 4 > d.length ? null : new DataView(d.buffer, d.byteOffset + at, 4).getUint32(0, false);
const targetRank = (t: Target): number => t.kind === 'Glyph' ? 0 : t.kind === 'Global' ? 1 : 2;
const targetKey = (t: Target): string => t.kind === 'Local' ? `Local:${t.fd}` : t.kind;

export function strip(cff: Uint8Array): number {
  let present = false;
  for (let i = 0; i + 1 < cff.length; i++) if (cff[i] === 12 && cff[i + 1] === 0) { present = true; break; }
  if (!present) return 0;
  const font = Font.parse(cff);
  if (font === null) return 0;
  const walker = new Walker(cff, font);
  for (let g = 0; g < font.charStrings.count(); g++) {
    walker.stems = 0;
    walker.stack.length = 0;
    const local = font.localFor(g);
    const [s, e] = font.charStrings.entry(g);
    if (walker.walk(s, e, { kind: 'Glyph' }, local, 0) === 'Fail') return 0;
  }
  const removals = new Map<string, { target: Target; positions: number[] }>();
  const ordered = Array.from(walker.found.values()).sort((a, b) => targetRank(a.target) - targetRank(b.target)
    || (a.target.kind === 'Local' ? a.target.fd : 0) - (b.target.kind === 'Local' ? b.target.fd : 0) || a.pos - b.pos);
  for (const { target, pos, safe } of ordered) {
    if (!safe) continue;
    const key = targetKey(target);
    let removal = removals.get(key);
    if (removal === undefined) { removal = { target, positions: [] }; removals.set(key, removal); }
    removal.positions.push(pos);
  }
  let removed = 0;
  for (const { target, positions } of removals.values()) {
    const index = target.kind === 'Glyph' ? font.charStrings : target.kind === 'Global' ? font.globalSubrs : font.localSubrs[target.fd] ?? null;
    if (index !== null) removed += compact(cff, index, positions);
  }
  return removed;
}

export function stripSfnt(sfnt: Uint8Array): number {
  const n = be16(sfnt, 4);
  if (n === null) return 0;
  for (let k = 0; k < n; k++) {
    const rec = 12 + k * 16;
    if (sfnt[rec] !== 67 || sfnt[rec + 1] !== 70 || sfnt[rec + 2] !== 70 || sfnt[rec + 3] !== 32) continue;
    const off = be32(sfnt, rec + 8);
    const len = be32(sfnt, rec + 12);
    if (off === null || len === null) return 0;
    return off + len <= sfnt.length ? strip(sfnt.subarray(off, off + len)) : 0;
  }
  return 0;
}

class Index {
  constructor(readonly offSize: number, readonly offsetsAt: number, readonly bounds: number[]) {}
  static read(d: Uint8Array, at: number): [Index, number] | null {
    const count = be16(d, at);
    if (count === null) return null;
    if (count === 0) return [new Index(1, at + 3, []), at + 2];
    const offSize = d[at + 2];
    if (offSize === undefined || offSize < 1 || offSize > 4) return null;
    const offsetsAt = at + 3;
    const dataStart = offsetsAt + (count + 1) * offSize - 1;
    const bounds: number[] = [];
    for (let i = 0; i <= count; i++) {
      const o = offsetsAt + i * offSize;
      if (o < 0 || o + offSize > d.length) return null;
      let raw = 0;
      for (const b of d.subarray(o, o + offSize)) raw = raw * 256 + b;
      bounds.push(dataStart + raw);
    }
    if (bounds.some((v, i) => i > 0 && bounds[i - 1]! > v) || bounds[bounds.length - 1]! > d.length) return null;
    return [new Index(offSize, offsetsAt, bounds), bounds[bounds.length - 1]!];
  }
  count(): number { return Math.max(0, this.bounds.length - 1); }
  entry(i: number): [number, number] { return [this.bounds[i]!, this.bounds[i + 1]!]; }
  bias(): number { return this.count() < 1240 ? 107 : this.count() < 33900 ? 1131 : 32768; }
}

class Font {
  constructor(readonly charStrings: Index, readonly globalSubrs: Index, readonly localSubrs: (Index | null)[], readonly fdSelect: Uint8Array | null) {}
  static parse(d: Uint8Array): Font | null {
    const hdr = d[2];
    if (hdr === undefined) return null;
    const names = Index.read(d, hdr);
    if (names === null) return null;
    const topRead = Index.read(d, names[1]);
    if (topRead === null || topRead[0].count() === 0) return null;
    const [ts, te] = topRead[0].entry(0);
    const top = dict(d.subarray(ts, te));
    if (top === null) return null;
    const strings = Index.read(d, topRead[1]);
    if (strings === null) return null;
    const globals = Index.read(d, strings[1]);
    if (globals === null) return null;
    if (top.has(0x0c06) && top.get(0x0c06)?.[0] !== 2) return null;
    const csAt = top.get(17)?.[0];
    if (csAt === undefined) return null;
    const chars = Index.read(d, Math.max(0, Math.trunc(csAt)));
    if (chars === null) return null;
    const fda = top.get(0x0c24);
    let locals: (Index | null)[];
    let select: Uint8Array | null;
    if (fda !== undefined) {
      if (fda[0] === undefined) return null;
      const array = Index.read(d, Math.max(0, Math.trunc(fda[0])));
      if (array === null) return null;
      locals = [];
      for (let k = 0; k < array[0].count(); k++) {
        const [s, e] = array[0].entry(k);
        const fontDict = dict(d.subarray(s, e));
        if (fontDict === null) return null;
        locals.push(privateSubrs(d, fontDict));
      }
      const selAt = top.get(0x0c25)?.[0];
      if (selAt === undefined) return null;
      select = fdSelect(d, Math.max(0, Math.trunc(selAt)), chars[0].count());
      if (select === null) return null;
    } else { locals = [privateSubrs(d, top)]; select = null; }
    return new Font(chars[0], globals[0], locals, select);
  }
  localFor(g: number): number | null {
    const fd = this.fdSelect === null ? 0 : this.fdSelect[g];
    return fd === undefined || this.localSubrs[fd] == null ? null : fd;
  }
}

function privateSubrs(d: Uint8Array, fontDict: Dict): Index | null {
  const p = fontDict.get(18);
  if (p?.[0] === undefined || p[1] === undefined) return null;
  const size = Math.max(0, Math.trunc(p[0]));
  const off = Math.max(0, Math.trunc(p[1]));
  if (off + size > d.length) return null;
  const privateDict = dict(d.subarray(off, off + size));
  const relative = privateDict?.get(19)?.[0];
  if (relative === undefined) return null;
  return Index.read(d, off + Math.max(0, Math.trunc(relative)))?.[0] ?? null;
}

function fdSelect(d: Uint8Array, at: number, nGlyphs: number): Uint8Array | null {
  if (d[at] === 0) return at + 1 + nGlyphs <= d.length ? d.slice(at + 1, at + 1 + nGlyphs) : null;
  if (d[at] !== 3) return null;
  const n = be16(d, at + 1);
  if (n === null) return null;
  const out = new Uint8Array(nGlyphs);
  for (let r = 0; r < n; r++) {
    const rec = at + 3 + r * 3;
    const first = be16(d, rec);
    const fd = d[rec + 2];
    const next = be16(d, rec + 3);
    if (first === null || fd === undefined || next === null) return null;
    for (let i = first; i < Math.min(next, nGlyphs); i++) out[i] = fd;
  }
  return out;
}

function dict(b: Uint8Array): Dict | null {
  const out: Dict = new Map();
  let operands: number[] = [];
  let i = 0;
  while (i < b.length) {
    const b0 = b[i]!;
    if (b0 <= 21) {
      let op = b0;
      if (b0 === 12) { i++; if (b[i] === undefined) return null; op = 0x0c00 | b[i]!; }
      out.set(op, operands);
      operands = [];
      i++;
    } else if (b0 === 28) {
      const value = be16(b, i + 1);
      if (value === null) return null;
      operands.push(value << 16 >> 16); i += 3;
    } else if (b0 === 29) {
      const value = be32(b, i + 1);
      if (value === null) return null;
      operands.push(value | 0); i += 5;
    } else if (b0 === 30) {
      // Original walk deliberately substitutes zero: this real is never an offset.
      i++;
      while (i < b.length && (b[i]! & 0x0f) !== 0x0f && (b[i]! >> 4) !== 0x0f) i++;
      i++; operands.push(0);
    } else if (b0 >= 32 && b0 <= 246) { operands.push(b0 - 139); i++; }
    else if (b0 >= 247 && b0 <= 250) { if (b[i + 1] === undefined) return null; operands.push((b0 - 247) * 256 + b[i + 1]! + 108); i += 2; }
    else if (b0 >= 251 && b0 <= 254) { if (b[i + 1] === undefined) return null; operands.push(-(b0 - 251) * 256 - b[i + 1]! - 108); i += 2; }
    else return null;
  }
  return out;
}

class Walker {
  stems = 0;
  readonly stack: number[] = [];
  budget = 4_000_000;
  readonly found = new Map<string, { target: Target; pos: number; safe: boolean }>();
  constructor(readonly d: Uint8Array, readonly font: Font) {}
  walk(start: number, end: number, target: Target, local: number | null, depth: number): Flow {
    if (depth > 10) return 'Fail';
    const d = this.d;
    let pos = start;
    while (pos < end) {
      if (this.budget === 0 || this.stack.length > 48) return 'Fail';
      this.budget--;
      const b0 = d[pos]!;
      const byte = (k: number): number | undefined => pos + k < end ? d[pos + k] : undefined;
      if (b0 >= 32 && b0 <= 246) { this.stack.push(b0 - 139); pos++; }
      else if (b0 >= 247 && b0 <= 250) { const b1 = byte(1); if (b1 === undefined) return 'Fail'; this.stack.push((b0 - 247) * 256 + b1 + 108); pos += 2; }
      else if (b0 >= 251 && b0 <= 254) { const b1 = byte(1); if (b1 === undefined) return 'Fail'; this.stack.push(-(b0 - 251) * 256 - b1 - 108); pos += 2; }
      else if (b0 === 28) { const a = byte(1), b = byte(2); if (a === undefined || b === undefined) return 'Fail'; this.stack.push(((a << 8) | b) << 16 >> 16); pos += 3; }
      else if (b0 === 255) { if (pos + 5 > end) return 'Fail'; const v = be32(d, pos + 1); if (v === null) return 'Fail'; this.stack.push((v | 0) / 65536); pos += 5; }
      else if ([1, 3, 18, 23].includes(b0)) { this.stems += Math.floor(this.stack.length / 2); this.stack.length = 0; pos++; }
      else if (b0 === 19 || b0 === 20) { this.stems += Math.floor(this.stack.length / 2); this.stack.length = 0; pos += 1 + Math.ceil(this.stems / 8); }
      else if (b0 === 10 || b0 === 29) {
        const n = this.stack.pop();
        if (n === undefined) return 'Fail';
        let index: Index;
        let subTarget: Target;
        if (b0 === 10) {
          if (local === null) return 'Fail';
          const i = this.font.localSubrs[local];
          if (i == null) return 'Fail';
          index = i; subTarget = { kind: 'Local', fd: local };
        } else { index = this.font.globalSubrs; subTarget = { kind: 'Global' }; }
        const k = Math.trunc(n) + index.bias();
        if (k < 0 || k >= index.count()) return 'Fail';
        const [s, e] = index.entry(k);
        const flow = this.walk(s, e, subTarget, local, depth + 1);
        if (flow !== 'Continue') return flow;
        pos++;
      } else if (b0 === 11) return 'Continue';
      else if (b0 === 14) return 'End';
      else if (b0 === 12) {
        const op2 = byte(1);
        if (op2 === undefined) return 'Fail';
        if (op2 === 0) {
          const key = `${targetKey(target)}:${pos}`;
          const previous = this.found.get(key);
          this.found.set(key, { target, pos, safe: (previous?.safe ?? true) && this.stack.length === 0 });
        } else if (op2 < 34 || op2 > 37) return 'Fail';
        this.stack.length = 0; pos += 2;
      } else if (b0 >= 0 && b0 <= 31) { this.stack.length = 0; pos++; }
    }
    return 'Continue';
  }
}

function compact(d: Uint8Array, index: Index, positions: readonly number[]): number {
  const data: number[] = [];
  const bounds: number[] = [];
  let cut = 0;
  let removed = 0;
  for (let i = 0; i < index.count(); i++) {
    bounds.push(data.length);
    const [s, e] = index.entry(i);
    let p = s;
    while (p < e) {
      if (positions[cut] === p && p + 2 <= e) { cut++; removed++; p += 2; continue; }
      data.push(d[p]!); p++;
    }
  }
  bounds.push(data.length);
  if (removed === 0) return 0;
  for (let i = 0; i < bounds.length; i++) {
    const v = bounds[i]! + 1;
    const at = index.offsetsAt + i * index.offSize;
    for (let k = 0; k < index.offSize; k++) d[at + k] = Math.floor(v / 2 ** (8 * (index.offSize - 1 - k))) & 255;
  }
  d.set(data, index.bounds[0]!);
  return removed;
}
