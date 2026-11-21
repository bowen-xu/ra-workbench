/**
 * Original docling-pdf/raster/fax.rs CCITTFaxDecode port of pdfium FaxDecoder.
 * Preserve partially decoded rows, overlong-run termination, permanent loss of
 * byte alignment after nonzero padding, and the original white=1 convention.
 */
import { BLACK_RUNS, WHITE_RUNS } from './fax-tables.mts';

export interface Params {
  k: number;
  endOfLine: boolean;
  byteAlign: boolean;
  blackIs1: boolean;
  columns: number;
  rows: number;
}

/** Original CreateFaxDecoder defaults; rows=0 lets image height bound decoding. */
export function defaultParams(): Params {
  return { k: 0, endOfLine: false, byteAlign: false, blackIs1: false, columns: 1728, rows: 0 };
}

interface BitPosition { value: number }

/** A null entry is pdfium GetNextLine returning nothing (DIB uses a zero row). */
export function decode(src: Uint8Array, p: Params, height: number): (Uint8Array | null)[] {
  const columns = p.columns;
  const rowPitch = pitch(columns);
  const limit = p.rows > 0 ? Math.min(p.rows, height) : height;
  const bitsize = src.length * 8;
  const bitpos: BitPosition = { value: 0 };
  let byteAlign = p.byteAlign;
  const reference = new Uint8Array(rowPitch).fill(0xff);
  const out: (Uint8Array | null)[] = [];
  for (let row = 0; row < height; row++) {
    if (row >= limit) { out.push(null); continue; }
    skipEol(src, bitpos);
    if (bitpos.value >= bitsize) { out.push(null); continue; }
    const line = new Uint8Array(rowPitch).fill(0xff);
    if (p.k < 0) {
      g4Row(src, bitpos, line, reference, columns);
      reference.set(line);
    } else if (p.k === 0) line1d(src, bitpos, line, columns);
    else {
      if (nextBit(src, bitpos)) line1d(src, bitpos, line, columns);
      else g4Row(src, bitpos, line, reference, columns);
      reference.set(line);
    }
    if (p.endOfLine) skipEol(src, bitpos);
    if (byteAlign && bitpos.value < bitsize) {
      let bitpos0 = bitpos.value;
      const bitpos1 = Math.floor((bitpos.value + 7) / 8) * 8;
      while (byteAlign && bitpos0 < bitpos1) {
        if (((src[Math.floor(bitpos0 / 8)] ?? 0) & (1 << (7 - bitpos0 % 8))) !== 0) byteAlign = false;
        else bitpos0++;
      }
      if (byteAlign) bitpos.value = bitpos1;
    }
    if (p.blackIs1) {
      for (let i = 0; i < line.length; i++) line[i] = ~(line[i] ?? 0);
    }
    out.push(line);
  }
  return out;
}

/** pdfium's 32-bit-aligned pitch for one bit per pixel. */
export function pitch(columns: number): number { return Math.ceil(columns / 32) * 4; }

function nextBit(src: Uint8Array, bitpos: BitPosition): boolean {
  const pos = bitpos.value;
  bitpos.value++;
  const byte = src[Math.floor(pos / 8)];
  return byte !== undefined && (byte & (1 << (7 - pos % 8))) !== 0;
}

/** Original FindBit: first matching bit in [start,max), or max. */
function findBit(buf: Uint8Array, max: number, start: number, bit: boolean): number {
  start = Math.max(start, 0);
  if (start >= max) return max;
  const xor = bit ? 0 : 0xff;
  let pos = start;
  while (pos < max && pos % 8 !== 0) {
    if (((((buf[Math.floor(pos / 8)] ?? 0) ^ xor) >> (7 - pos % 8)) & 1) === 1) return pos;
    pos++;
  }
  while (pos + 8 <= max) {
    const b = (buf[Math.floor(pos / 8)] ?? 0) ^ xor;
    if (b !== 0) return pos + Math.clz32(b) - 24;
    pos += 8;
  }
  while (pos < max) {
    if (((((buf[Math.floor(pos / 8)] ?? 0) ^ xor) >> (7 - pos % 8)) & 1) === 1) return pos;
    pos++;
  }
  return max;
}

/** FaxG4FindB1B2: reference transitions to the right of a0. */
function findB1B2(reference: Uint8Array, columns: number, a0: number, a0color: boolean): [number, number] {
  let firstBit = a0 < 0 || ((reference[Math.floor(a0 / 8)] ?? 0) & (1 << (7 - a0 % 8))) !== 0;
  let b1 = findBit(reference, columns, a0 + 1, !firstBit);
  if (b1 >= columns) return [columns, columns];
  if (firstBit !== a0color) {
    b1 = findBit(reference, columns, (b1 | 0) + 1, firstBit);
    firstBit = !firstBit;
  }
  if (b1 >= columns) return [columns, columns];
  const b2 = findBit(reference, columns, (b1 | 0) + 1, firstBit);
  return [b1, b2];
}

/** FaxFillBits subtracts instead of ANDing: damaged overlapping runs wrap u8. */
function fillBits(dest: Uint8Array, columns: number, startpos: number, endpos: number): void {
  startpos = Math.max(startpos, 0);
  endpos = Math.min(columns | 0, Math.max(0, endpos));
  if (startpos >= endpos) return;
  const firstByte = Math.floor(startpos / 8);
  const lastByte = Math.floor((endpos - 1) / 8);
  if (firstByte === lastByte) {
    for (let i = startpos % 8; i <= (endpos - 1) % 8; i++) dest[firstByte] = (dest[firstByte] ?? 0) - (1 << (7 - i));
    return;
  }
  for (let i = startpos % 8; i < 8; i++) dest[firstByte] = (dest[firstByte] ?? 0) - (1 << (7 - i));
  for (let i = 0; i <= (endpos - 1) % 8; i++) dest[lastByte] = (dest[lastByte] ?? 0) - (1 << (7 - i));
  if (lastByte > firstByte + 1) dest.fill(0, firstByte + 1, lastByte);
}

/** Modified-Huffman run lookup, retaining null on invalid code or exhausted data. */
function getRun(ins: Uint8Array, src: Uint8Array, bitpos: BitPosition): number | null {
  const bitsize = src.length * 8;
  let code = 0;
  let off = 0;
  for (;;) {
    const n = ins[off];
    if (n === undefined) return null;
    off++;
    if (n === 0xff || bitpos.value >= bitsize) return null;
    code = (code << 1) >>> 0;
    if (((src[Math.floor(bitpos.value / 8)] ?? 0) & (1 << (7 - bitpos.value % 8))) !== 0) code = (code + 1) >>> 0;
    bitpos.value++;
    const next = off + n * 3;
    while (off < next) {
      if (ins[off] === code) return (ins[off + 1] ?? 0) + (ins[off + 2] ?? 0) * 256;
      off += 3;
    }
  }
}

/** FaxG4GetRow: the original T.6 table-1 state machine and early exits. */
function g4Row(src: Uint8Array, bitpos: BitPosition, dest: Uint8Array, reference: Uint8Array, columns: number): void {
  let a0 = -1;
  let a0color = true;
  const bitsize = src.length * 8;
  const cols = columns | 0;
  for (;;) {
    if (bitpos.value >= bitsize) return;
    let vDelta = 0;
    if (!nextBit(src, bitpos)) {
      if (bitpos.value >= bitsize) return;
      const bit1 = nextBit(src, bitpos);
      if (bitpos.value >= bitsize) return;
      const bit2 = nextBit(src, bitpos);
      if (bit1) vDelta = bit2 ? 1 : -1;
      else if (bit2) {
        // Horizontal: the original two run loops have separate bounds/settlement.
        let runLen1 = 0;
        for (;;) {
          const run = getRun(a0color ? WHITE_RUNS : BLACK_RUNS, src, bitpos);
          if (run === null) return;
          runLen1 += run;
          if (runLen1 > cols) return;
          if (run < 64) break;
        }
        if (a0 < 0) runLen1++;
        const a1 = a0 + runLen1;
        if (!a0color) fillBits(dest, columns, a0, a1);
        let runLen2 = 0;
        for (;;) {
          const run = getRun(a0color ? BLACK_RUNS : WHITE_RUNS, src, bitpos);
          if (run === null) return;
          runLen2 += run;
          if (runLen2 > cols) return;
          if (run < 64) break;
        }
        const a2 = a1 + runLen2;
        if (a0color) fillBits(dest, columns, a1, a2);
        a0 = a2;
        if (a0 < cols) continue;
        return;
      } else {
        if (bitpos.value >= bitsize) return;
        if (nextBit(src, bitpos)) {
          // Pass.
          const [, b2] = findB1B2(reference, columns, a0, a0color);
          if (!a0color) fillBits(dest, columns, a0, b2 | 0);
          if (b2 >= columns) return;
          a0 = b2 | 0;
          continue;
        }
        if (bitpos.value >= bitsize) return;
        const nextBit1 = nextBit(src, bitpos);
        if (bitpos.value >= bitsize) return;
        const nextBit2 = nextBit(src, bitpos);
        if (nextBit1) vDelta = nextBit2 ? 2 : -2;
        else if (nextBit2) {
          if (bitpos.value >= bitsize) return;
          vDelta = nextBit(src, bitpos) ? 3 : -3;
        } else {
          if (bitpos.value >= bitsize) return;
          // Extension.
          if (nextBit(src, bitpos)) { bitpos.value += 3; continue; }
          bitpos.value += 5;
          return;
        }
      }
    }
    // V(0) falls through with vDelta=0.
    const [b1] = findB1B2(reference, columns, a0, a0color);
    const a1 = (b1 | 0) + vDelta;
    if (!a0color) fillBits(dest, columns, a0, a1);
    if (a1 >= cols) return;
    // Picture-element positions must advance monotonically, even on damaged input.
    if (a0 >= a1) return;
    a0 = a1;
    a0color = !a0color;
  }
}

/** FaxSkipEOL: only consume a one after at least eleven zeros; otherwise rewind. */
function skipEol(src: Uint8Array, bitpos: BitPosition): void {
  const bitsize = src.length * 8;
  const start = bitpos.value;
  while (bitpos.value < bitsize) {
    if (!nextBit(src, bitpos)) continue;
    if (bitpos.value - start <= 11) bitpos.value = start;
    return;
  }
}

/** FaxGet1DLine: original white/black alternation and invalid-code recovery. */
function line1d(src: Uint8Array, bitpos: BitPosition, dest: Uint8Array, columns: number): void {
  const bitsize = src.length * 8;
  let color = true;
  let startpos = 0;
  const cols = columns | 0;
  for (;;) {
    if (bitpos.value >= bitsize) return;
    let runLen = 0;
    for (;;) {
      const run = getRun(color ? WHITE_RUNS : BLACK_RUNS, src, bitpos);
      if (run === null) {
        while (bitpos.value < bitsize) {
          if (nextBit(src, bitpos)) return;
        }
        return;
      }
      runLen += run;
      if (runLen > cols) return;
      if (run < 64) break;
    }
    if (!color) fillBits(dest, columns, startpos, startpos + runLen);
    startpos += runLen;
    if (startpos >= cols) break;
    color = !color;
  }
}
