/** jidctred/jidctint range-limit table lookup, including corrupt-data wrapping. */
export function idctRangeLimit(x: number): number {
  const i = x & 1023;
  if (i <= 127) return 128 + i;
  if (i <= 511) return 255;
  if (i <= 895) return 0;
  return i - 896;
}

export function rangeLimit(x: number): number { return Math.min(255, Math.max(0, x)); }

/** Original h2v1_fancy_upsample triangle filter and alternating rounding. */
export function h2v1Fancy(input: Uint8Array, out: Uint8Array): void {
  const n = input.length;
  const at = (i: number): number => input[i] ?? 0;
  out[0] = input[0] ?? 0;
  out[1] = (at(0) * 3 + at(1) + 2) >> 2;
  for (let i = 1; i < n - 1; i++) {
    const v = at(i) * 3;
    out[2 * i] = (v + at(i - 1) + 1) >> 2;
    out[2 * i + 1] = (v + at(i + 1) + 2) >> 2;
  }
  out[2 * (n - 1)] = (at(n - 1) * 3 + at(n - 2) + 1) >> 2;
  out[2 * (n - 1) + 1] = input[n - 1] ?? 0;
}

/** Original h2v2_fancy_upsample vertical and horizontal triangle filter. */
export function h2v2Fancy(near: Uint8Array, far: Uint8Array, out: Uint8Array): void {
  const n = near.length;
  const colsum = (i: number): number => (near[i] ?? 0) * 3 + (far[i] ?? 0);
  let current = colsum(0);
  let next = colsum(1);
  out[0] = (current * 4 + 8) >> 4;
  out[1] = (current * 3 + next + 7) >> 4;
  let last = current;
  current = next;
  for (let i = 1; i < n - 1; i++) {
    next = colsum(i + 1);
    out[2 * i] = (current * 3 + last + 8) >> 4;
    out[2 * i + 1] = (current * 3 + next + 7) >> 4;
    last = current;
    current = next;
  }
  out[2 * (n - 1)] = (current * 3 + last + 8) >> 4;
  out[2 * (n - 1) + 1] = (current * 4 + 7) >> 4;
}

export interface YccTables { crR: Int32Array; cbB: Int32Array; crG: Int32Array; cbG: Int32Array }

/** jdcolor.c's original 16.16 tables, rather than floating-point per-pixel RGB. */
export function yccTables(): YccTables {
  const t: YccTables = {
    crR: new Int32Array(256), cbB: new Int32Array(256),
    crG: new Int32Array(256), cbG: new Int32Array(256),
  };
  const scaleBits = 16;
  const oneHalf = 1 << (scaleBits - 1);
  const fix = (x: number): number => Math.trunc(x * (1 << scaleBits) + 0.5);
  for (let i = 0; i < 256; i++) {
    const x = i - 128;
    t.crR[i] = (fix(1.402) * x + oneHalf) >> scaleBits;
    t.cbB[i] = (fix(1.772) * x + oneHalf) >> scaleBits;
    t.crG[i] = -fix(0.71414) * x;
    t.cbG[i] = -fix(0.34414) * x + oneHalf;
  }
  return t;
}
