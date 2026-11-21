import { idctRangeLimit } from './colour.mts';

// Rust's wrapping i32 arithmetic is explicit at each original operation.
const add = (a: number, b: number): number => (a + b) | 0;
const sub = (a: number, b: number): number => (a - b) | 0;
const mul = (a: number, b: number): number => Math.imul(a, b);
const CONST_BITS = 13;
const PASS1_BITS = 2;
function descale(x: number, n: number): number { return add(x, 1 << (n - 1)) >> n; }

export function idct(dct: number, coef: Int16Array, q: Uint16Array, samples: Uint8Array, bi: number, bw: number): void {
  switch (dct) {
    case 8: idctIslow(coef, q, samples, bi, bw); break;
    case 4: idct4x4(coef, q, samples, bi, bw); break;
    case 2: idct2x2(coef, q, samples, bi, bw); break;
    default: idct1x1(coef, q, samples, bi, bw); break;
  }
}

/** jpeg_idct_4x4 (jidctred.c), including the unused fourth column. */
function idct4x4(coef: Int16Array, q: Uint16Array, samples: Uint8Array, bi: number, bw: number): void {
  const FIX_0_211164243 = 1730;
  const FIX_0_509795579 = 4176;
  const FIX_0_601344887 = 4926;
  const FIX_0_765366865 = 6270;
  const FIX_0_899976223 = 7373;
  const FIX_1_061594337 = 8697;
  const FIX_1_451774981 = 11893;
  const FIX_1_847759065 = 15137;
  const FIX_2_172734803 = 17799;
  const FIX_2_562915447 = 20995;
  const dq = (k: number): number => mul(coef[k]!, q[k]!);
  const ws = new Int32Array(32);
  for (let col = 0; col < 8; col++) {
    if (col === 4) continue;
    if ([1, 2, 3, 5, 6, 7].every(r => coef[r * 8 + col] === 0)) {
      const dc = dq(col) << PASS1_BITS;
      for (let r = 0; r < 4; r++) ws[r * 8 + col] = dc;
      continue;
    }
    let tmp0 = dq(col) << (CONST_BITS + 1);
    let z2 = dq(2 * 8 + col);
    let z3 = dq(6 * 8 + col);
    let tmp2 = add(mul(z2, FIX_1_847759065), mul(z3, -FIX_0_765366865));
    const tmp10 = add(tmp0, tmp2);
    const tmp12 = sub(tmp0, tmp2);
    const z1 = dq(7 * 8 + col);
    z2 = dq(5 * 8 + col);
    z3 = dq(3 * 8 + col);
    const z4 = dq(8 + col);
    tmp0 = add(add(add(mul(z1, -FIX_0_211164243), mul(z2, FIX_1_451774981)), mul(z3, -FIX_2_172734803)), mul(z4, FIX_1_061594337));
    tmp2 = add(add(add(mul(z1, -FIX_0_509795579), mul(z2, -FIX_0_601344887)), mul(z3, FIX_0_899976223)), mul(z4, FIX_2_562915447));
    const n = CONST_BITS - PASS1_BITS + 1;
    ws[col] = descale(add(tmp10, tmp2), n);
    ws[3 * 8 + col] = descale(sub(tmp10, tmp2), n);
    ws[8 + col] = descale(add(tmp12, tmp0), n);
    ws[2 * 8 + col] = descale(sub(tmp12, tmp0), n);
  }
  const stride = bw * 4;
  const bx = bi % bw;
  const by = Math.floor(bi / bw);
  for (let row = 0; row < 4; row++) {
    const w = ws.subarray(row * 8, row * 8 + 8);
    const wv = (index: number): number => w[index]!;
    const off = (by * 4 + row) * stride + bx * 4;
    const out = samples.subarray(off, off + 4);
    if ([1, 2, 3, 5, 6, 7].every(k => w[k] === 0)) {
      out.fill(idctRangeLimit(descale(wv(0), PASS1_BITS + 3)));
      continue;
    }
    let tmp0 = wv(0) << (CONST_BITS + 1);
    let tmp2 = add(mul(wv(2), FIX_1_847759065), mul(wv(6), -FIX_0_765366865));
    const tmp10 = add(tmp0, tmp2);
    const tmp12 = sub(tmp0, tmp2);
    const [z1, z2, z3, z4] = [wv(7), wv(5), wv(3), wv(1)];
    tmp0 = add(add(add(mul(z1, -FIX_0_211164243), mul(z2, FIX_1_451774981)), mul(z3, -FIX_2_172734803)), mul(z4, FIX_1_061594337));
    tmp2 = add(add(add(mul(z1, -FIX_0_509795579), mul(z2, -FIX_0_601344887)), mul(z3, FIX_0_899976223)), mul(z4, FIX_2_562915447));
    const n = CONST_BITS + PASS1_BITS + 3 + 1;
    out[0] = idctRangeLimit(descale(add(tmp10, tmp2), n));
    out[3] = idctRangeLimit(descale(sub(tmp10, tmp2), n));
    out[1] = idctRangeLimit(descale(add(tmp12, tmp0), n));
    out[2] = idctRangeLimit(descale(sub(tmp12, tmp0), n));
  }
}

/** jpeg_idct_2x2 (jidctred.c), skipping columns 2, 4 and 6. */
function idct2x2(coef: Int16Array, q: Uint16Array, samples: Uint8Array, bi: number, bw: number): void {
  const FIX_0_720959822 = 5906;
  const FIX_0_850430095 = 6967;
  const FIX_1_272758580 = 10426;
  const FIX_3_624509785 = 29692;
  const dq = (k: number): number => mul(coef[k]!, q[k]!);
  const ws = new Int32Array(16);
  for (const col of [0, 1, 3, 5, 7]) {
    if ([1, 3, 5, 7].every(r => coef[r * 8 + col] === 0)) {
      const dc = dq(col) << PASS1_BITS;
      ws[col] = dc;
      ws[8 + col] = dc;
      continue;
    }
    const tmp10 = dq(col) << (CONST_BITS + 2);
    const tmp0 = add(add(add(mul(dq(7 * 8 + col), -FIX_0_720959822), mul(dq(5 * 8 + col), FIX_0_850430095)), mul(dq(3 * 8 + col), -FIX_1_272758580)), mul(dq(8 + col), FIX_3_624509785));
    const n = CONST_BITS - PASS1_BITS + 2;
    ws[col] = descale(add(tmp10, tmp0), n);
    ws[8 + col] = descale(sub(tmp10, tmp0), n);
  }
  const stride = bw * 2;
  const bx = bi % bw;
  const by = Math.floor(bi / bw);
  for (let row = 0; row < 2; row++) {
    const w = ws.subarray(row * 8, row * 8 + 8);
    const wv = (index: number): number => w[index]!;
    const off = (by * 2 + row) * stride + bx * 2;
    const out = samples.subarray(off, off + 2);
    if ([1, 3, 5, 7].every(k => w[k] === 0)) {
      out.fill(idctRangeLimit(descale(wv(0), PASS1_BITS + 3)));
      continue;
    }
    const tmp10 = wv(0) << (CONST_BITS + 2);
    const tmp0 = add(add(add(mul(wv(7), -FIX_0_720959822), mul(wv(5), FIX_0_850430095)), mul(wv(3), -FIX_1_272758580)), mul(wv(1), FIX_3_624509785));
    const n = CONST_BITS + PASS1_BITS + 3 + 2;
    out[0] = idctRangeLimit(descale(add(tmp10, tmp0), n));
    out[1] = idctRangeLimit(descale(sub(tmp10, tmp0), n));
  }
}

/** jpeg_idct_1x1: just the DC term, scaled by one eighth. */
function idct1x1(coef: Int16Array, q: Uint16Array, samples: Uint8Array, bi: number, bw: number): void {
  const dc = descale(mul(coef[0]!, q[0]!), 3);
  const bx = bi % bw;
  const by = Math.floor(bi / bw);
  samples[by * bw + bx] = idctRangeLimit(dc);
}

/** jpeg_idct_islow (jidctint.c), preserving each original fixed-point step. */
function idctIslow(coef: Int16Array, q: Uint16Array, samples: Uint8Array, bi: number, bw: number): void {
  const FIX_0_298631336 = 2446;
  const FIX_0_390180644 = 3196;
  const FIX_0_541196100 = 4433;
  const FIX_0_765366865 = 6270;
  const FIX_0_899976223 = 7373;
  const FIX_1_175875602 = 9633;
  const FIX_1_501321110 = 12299;
  const FIX_1_847759065 = 15137;
  const FIX_1_961570560 = 16069;
  const FIX_2_053119869 = 16819;
  const FIX_2_562915447 = 20995;
  const FIX_3_072711026 = 25172;
  const dq = (k: number): number => mul(coef[k]!, q[k]!);
  const ws = new Int32Array(64);
  // Pass 1: columns.
  for (let col = 0; col < 8; col++) {
    if ([1, 2, 3, 4, 5, 6, 7].every(r => coef[r * 8 + col] === 0)) {
      const dc = dq(col) << PASS1_BITS;
      for (let r = 0; r < 8; r++) ws[r * 8 + col] = dc;
      continue;
    }
    let z2 = dq(2 * 8 + col);
    let z3 = dq(6 * 8 + col);
    let z1 = mul(add(z2, z3), FIX_0_541196100);
    let tmp2 = add(z1, mul(z3, -FIX_1_847759065));
    let tmp3 = add(z1, mul(z2, FIX_0_765366865));
    z2 = dq(col);
    z3 = dq(4 * 8 + col);
    let tmp0 = add(z2, z3) << CONST_BITS;
    let tmp1 = sub(z2, z3) << CONST_BITS;
    const tmp10 = add(tmp0, tmp3);
    const tmp13 = sub(tmp0, tmp3);
    const tmp11 = add(tmp1, tmp2);
    const tmp12 = sub(tmp1, tmp2);
    tmp0 = dq(7 * 8 + col);
    tmp1 = dq(5 * 8 + col);
    tmp2 = dq(3 * 8 + col);
    tmp3 = dq(8 + col);
    z1 = add(tmp0, tmp3);
    z2 = add(tmp1, tmp2);
    z3 = add(tmp0, tmp2);
    let z4 = add(tmp1, tmp3);
    const z5 = mul(add(z3, z4), FIX_1_175875602);
    tmp0 = mul(tmp0, FIX_0_298631336);
    tmp1 = mul(tmp1, FIX_2_053119869);
    tmp2 = mul(tmp2, FIX_3_072711026);
    tmp3 = mul(tmp3, FIX_1_501321110);
    z1 = mul(z1, -FIX_0_899976223);
    z2 = mul(z2, -FIX_2_562915447);
    z3 = add(mul(z3, -FIX_1_961570560), z5);
    z4 = add(mul(z4, -FIX_0_390180644), z5);
    tmp0 = add(add(tmp0, z1), z3);
    tmp1 = add(add(tmp1, z2), z4);
    tmp2 = add(add(tmp2, z2), z3);
    tmp3 = add(add(tmp3, z1), z4);
    const n = CONST_BITS - PASS1_BITS;
    ws[col] = descale(add(tmp10, tmp3), n);
    ws[7 * 8 + col] = descale(sub(tmp10, tmp3), n);
    ws[8 + col] = descale(add(tmp11, tmp2), n);
    ws[6 * 8 + col] = descale(sub(tmp11, tmp2), n);
    ws[2 * 8 + col] = descale(add(tmp12, tmp1), n);
    ws[5 * 8 + col] = descale(sub(tmp12, tmp1), n);
    ws[3 * 8 + col] = descale(add(tmp13, tmp0), n);
    ws[4 * 8 + col] = descale(sub(tmp13, tmp0), n);
  }
  // Pass 2: rows.
  const stride = bw * 8;
  const bx = bi % bw;
  const by = Math.floor(bi / bw);
  for (let row = 0; row < 8; row++) {
    const w = ws.subarray(row * 8, row * 8 + 8);
    const wv = (index: number): number => w[index]!;
    const outOff = (by * 8 + row) * stride + bx * 8;
    const out = samples.subarray(outOff, outOff + 8);
    const n = CONST_BITS + PASS1_BITS + 3;
    if (w.subarray(1).every(v => v === 0)) {
      out.fill(idctRangeLimit(descale(wv(0), PASS1_BITS + 3)));
      continue;
    }
    let z2 = wv(2);
    let z3 = wv(6);
    let z1 = mul(add(z2, z3), FIX_0_541196100);
    let tmp2 = add(z1, mul(z3, -FIX_1_847759065));
    let tmp3 = add(z1, mul(z2, FIX_0_765366865));
    let tmp0 = add(wv(0), wv(4)) << CONST_BITS;
    let tmp1 = sub(wv(0), wv(4)) << CONST_BITS;
    const tmp10 = add(tmp0, tmp3);
    const tmp13 = sub(tmp0, tmp3);
    const tmp11 = add(tmp1, tmp2);
    const tmp12 = sub(tmp1, tmp2);
    tmp0 = wv(7);
    tmp1 = wv(5);
    tmp2 = wv(3);
    tmp3 = wv(1);
    z1 = add(tmp0, tmp3);
    z2 = add(tmp1, tmp2);
    z3 = add(tmp0, tmp2);
    let z4 = add(tmp1, tmp3);
    const z5 = mul(add(z3, z4), FIX_1_175875602);
    tmp0 = mul(tmp0, FIX_0_298631336);
    tmp1 = mul(tmp1, FIX_2_053119869);
    tmp2 = mul(tmp2, FIX_3_072711026);
    tmp3 = mul(tmp3, FIX_1_501321110);
    z1 = mul(z1, -FIX_0_899976223);
    z2 = mul(z2, -FIX_2_562915447);
    z3 = add(mul(z3, -FIX_1_961570560), z5);
    z4 = add(mul(z4, -FIX_0_390180644), z5);
    tmp0 = add(add(tmp0, z1), z3);
    tmp1 = add(add(tmp1, z2), z4);
    tmp2 = add(add(tmp2, z2), z3);
    tmp3 = add(add(tmp3, z1), z4);
    out[0] = idctRangeLimit(descale(add(tmp10, tmp3), n));
    out[7] = idctRangeLimit(descale(sub(tmp10, tmp3), n));
    out[1] = idctRangeLimit(descale(add(tmp11, tmp2), n));
    out[6] = idctRangeLimit(descale(sub(tmp11, tmp2), n));
    out[2] = idctRangeLimit(descale(add(tmp12, tmp1), n));
    out[5] = idctRangeLimit(descale(sub(tmp12, tmp1), n));
    out[3] = idctRangeLimit(descale(add(tmp13, tmp0), n));
    out[4] = idctRangeLimit(descale(sub(tmp13, tmp0), n));
  }
}
