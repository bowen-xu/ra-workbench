import {createHash, createPublicKey, verify} from 'node:crypto';

const PUBLIC_KEY_BYTES = 42;
const SIGNATURE_BYTES = 74;
const PUBLIC_KEY_ALGORITHM = Buffer.from('Ed', 'ascii');
const SIGNATURE_ALGORITHM = Buffer.from('ED', 'ascii');
const SIGNATURE_ALGORITHM_SHA512 = Buffer.from('S5', 'ascii');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export type MinisignDigestAlgorithm = 'blake2b512' | 'sha512';

// RFC 7693 BLAKE2b-512 initialization vector (split into unsigned 32-bit lo/hi pairs).
// Pure TypeScript implementation ensures identical streaming support under both
// Node.js (OpenSSL) and Electron (BoringSSL, which omits OpenSSL's blake2b512).
const BLAKE2B_IV_LO = new Uint32Array([
  0xf3bcc908, 0x84caa73b, 0xfe94f82b, 0x5f1d36f1,
  0xade682d1, 0x2b3e6c1f, 0xfb41bd6b, 0x137e2179,
]);
const BLAKE2B_IV_HI = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);
const BLAKE2B_SIGMA = new Uint8Array([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
  11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4,
  7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
  9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13,
  2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
  12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11,
  13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
  6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5,
  10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
]);

export class Blake2b512 {
  private readonly hLo = new Uint32Array(BLAKE2B_IV_LO);
  private readonly hHi = new Uint32Array(BLAKE2B_IV_HI);
  private readonly mLo = new Uint32Array(16);
  private readonly mHi = new Uint32Array(16);
  private readonly block = new Uint8Array(128);
  private blockOffset = 0;
  private tLo = 0;
  private tHi = 0;
  private finalized = false;

  constructor() {
    // Parameter block for unkeyed 64-byte BLAKE2b-512: fanout=1, depth=1, digestLength=64.
    this.hLo[0] = (this.hLo[0]! ^ 0x01010040) >>> 0;
  }

  update(input: Uint8Array): this {
    if (this.finalized) throw new Error('BLAKE2B_ALREADY_FINALIZED');
    let offset = 0;
    const length = input.byteLength;
    while (offset < length) {
      if (this.blockOffset === 128) {
        this.incrementCounter(128);
        this.compress(this.block, 0, false);
        this.blockOffset = 0;
      }
      if (this.blockOffset === 0 && length - offset > 128) {
        this.incrementCounter(128);
        this.compress(input, offset, false);
        offset += 128;
        continue;
      }
      const take = Math.min(128 - this.blockOffset, length - offset);
      this.block.set(input.subarray(offset, offset + take), this.blockOffset);
      this.blockOffset += take;
      offset += take;
    }
    return this;
  }

  digest(): Buffer {
    if (this.finalized) throw new Error('BLAKE2B_ALREADY_FINALIZED');
    this.finalized = true;
    this.incrementCounter(this.blockOffset);
    this.block.fill(0, this.blockOffset);
    this.compress(this.block, 0, true);
    const out = Buffer.allocUnsafe(64);
    for (let i = 0; i < 8; i += 1) {
      out.writeUInt32LE(this.hLo[i]!, i * 8);
      out.writeUInt32LE(this.hHi[i]!, i * 8 + 4);
    }
    return out;
  }

  private incrementCounter(bytes: number): void {
    const nextLo = (this.tLo + bytes) >>> 0;
    if (nextLo < this.tLo) this.tHi = (this.tHi + 1) >>> 0;
    this.tLo = nextLo;
  }

  private compress(source: Uint8Array, base: number, isLast: boolean): void {
    const hLo = this.hLo;
    const hHi = this.hHi;
    const mLo = this.mLo;
    const mHi = this.mHi;

    let v0l = hLo[0]!, v0h = hHi[0]!;
    let v1l = hLo[1]!, v1h = hHi[1]!;
    let v2l = hLo[2]!, v2h = hHi[2]!;
    let v3l = hLo[3]!, v3h = hHi[3]!;
    let v4l = hLo[4]!, v4h = hHi[4]!;
    let v5l = hLo[5]!, v5h = hHi[5]!;
    let v6l = hLo[6]!, v6h = hHi[6]!;
    let v7l = hLo[7]!, v7h = hHi[7]!;
    let v8l = BLAKE2B_IV_LO[0]!, v8h = BLAKE2B_IV_HI[0]!;
    let v9l = BLAKE2B_IV_LO[1]!, v9h = BLAKE2B_IV_HI[1]!;
    let v10l = BLAKE2B_IV_LO[2]!, v10h = BLAKE2B_IV_HI[2]!;
    let v11l = BLAKE2B_IV_LO[3]!, v11h = BLAKE2B_IV_HI[3]!;
    let v12l = (BLAKE2B_IV_LO[4]! ^ this.tLo) >>> 0, v12h = (BLAKE2B_IV_HI[4]! ^ this.tHi) >>> 0;
    let v13l = BLAKE2B_IV_LO[5]!, v13h = BLAKE2B_IV_HI[5]!;
    let v14l = isLast ? (~BLAKE2B_IV_LO[6]!) >>> 0 : BLAKE2B_IV_LO[6]!;
    let v14h = isLast ? (~BLAKE2B_IV_HI[6]!) >>> 0 : BLAKE2B_IV_HI[6]!;
    let v15l = BLAKE2B_IV_LO[7]!, v15h = BLAKE2B_IV_HI[7]!;

    for (let i = 0; i < 16; i += 1) {
      const p = base + i * 8;
      mLo[i] = (source[p]! | (source[p + 1]! << 8) | (source[p + 2]! << 16) | (source[p + 3]! << 24)) >>> 0;
      mHi[i] = (source[p + 4]! | (source[p + 5]! << 8) | (source[p + 6]! << 16) | (source[p + 7]! << 24)) >>> 0;
    }

    let sLo = 0, sHi = 0, tLo = 0, tHi = 0, idx = 0;

    for (let round = 0; round < 12; round += 1) {
      const r = round * 16;
      // Column 0: (0, 4, 8, 12)
      idx = BLAKE2B_SIGMA[r]!;
      sLo = (v0l + v4l) >>> 0; sHi = (v0h + v4h + (sLo < v0l ? 1 : 0)) >>> 0;
      v0l = (sLo + mLo[idx]!) >>> 0; v0h = (sHi + mHi[idx]! + (v0l < sLo ? 1 : 0)) >>> 0;
      tLo = (v12l ^ v0l) >>> 0; tHi = (v12h ^ v0h) >>> 0; v12l = tHi; v12h = tLo;
      sLo = (v8l + v12l) >>> 0; v8h = (v8h + v12h + (sLo < v8l ? 1 : 0)) >>> 0; v8l = sLo;
      tLo = (v4l ^ v8l) >>> 0; tHi = (v4h ^ v8h) >>> 0;
      v4l = ((tLo >>> 24) | (tHi << 8)) >>> 0; v4h = ((tHi >>> 24) | (tLo << 8)) >>> 0;
      idx = BLAKE2B_SIGMA[r + 1]!;
      sLo = (v0l + v4l) >>> 0; sHi = (v0h + v4h + (sLo < v0l ? 1 : 0)) >>> 0;
      v0l = (sLo + mLo[idx]!) >>> 0; v0h = (sHi + mHi[idx]! + (v0l < sLo ? 1 : 0)) >>> 0;
      tLo = (v12l ^ v0l) >>> 0; tHi = (v12h ^ v0h) >>> 0;
      v12l = ((tLo >>> 16) | (tHi << 16)) >>> 0; v12h = ((tHi >>> 16) | (tLo << 16)) >>> 0;
      sLo = (v8l + v12l) >>> 0; v8h = (v8h + v12h + (sLo < v8l ? 1 : 0)) >>> 0; v8l = sLo;
      tLo = (v4l ^ v8l) >>> 0; tHi = (v4h ^ v8h) >>> 0;
      v4l = ((tLo << 1) | (tHi >>> 31)) >>> 0; v4h = ((tHi << 1) | (tLo >>> 31)) >>> 0;

      // Column 1: (1, 5, 9, 13)
      idx = BLAKE2B_SIGMA[r + 2]!;
      sLo = (v1l + v5l) >>> 0; sHi = (v1h + v5h + (sLo < v1l ? 1 : 0)) >>> 0;
      v1l = (sLo + mLo[idx]!) >>> 0; v1h = (sHi + mHi[idx]! + (v1l < sLo ? 1 : 0)) >>> 0;
      tLo = (v13l ^ v1l) >>> 0; tHi = (v13h ^ v1h) >>> 0; v13l = tHi; v13h = tLo;
      sLo = (v9l + v13l) >>> 0; v9h = (v9h + v13h + (sLo < v9l ? 1 : 0)) >>> 0; v9l = sLo;
      tLo = (v5l ^ v9l) >>> 0; tHi = (v5h ^ v9h) >>> 0;
      v5l = ((tLo >>> 24) | (tHi << 8)) >>> 0; v5h = ((tHi >>> 24) | (tLo << 8)) >>> 0;
      idx = BLAKE2B_SIGMA[r + 3]!;
      sLo = (v1l + v5l) >>> 0; sHi = (v1h + v5h + (sLo < v1l ? 1 : 0)) >>> 0;
      v1l = (sLo + mLo[idx]!) >>> 0; v1h = (sHi + mHi[idx]! + (v1l < sLo ? 1 : 0)) >>> 0;
      tLo = (v13l ^ v1l) >>> 0; tHi = (v13h ^ v1h) >>> 0;
      v13l = ((tLo >>> 16) | (tHi << 16)) >>> 0; v13h = ((tHi >>> 16) | (tLo << 16)) >>> 0;
      sLo = (v9l + v13l) >>> 0; v9h = (v9h + v13h + (sLo < v9l ? 1 : 0)) >>> 0; v9l = sLo;
      tLo = (v5l ^ v9l) >>> 0; tHi = (v5h ^ v9h) >>> 0;
      v5l = ((tLo << 1) | (tHi >>> 31)) >>> 0; v5h = ((tHi << 1) | (tLo >>> 31)) >>> 0;

      // Column 2: (2, 6, 10, 14)
      idx = BLAKE2B_SIGMA[r + 4]!;
      sLo = (v2l + v6l) >>> 0; sHi = (v2h + v6h + (sLo < v2l ? 1 : 0)) >>> 0;
      v2l = (sLo + mLo[idx]!) >>> 0; v2h = (sHi + mHi[idx]! + (v2l < sLo ? 1 : 0)) >>> 0;
      tLo = (v14l ^ v2l) >>> 0; tHi = (v14h ^ v2h) >>> 0; v14l = tHi; v14h = tLo;
      sLo = (v10l + v14l) >>> 0; v10h = (v10h + v14h + (sLo < v10l ? 1 : 0)) >>> 0; v10l = sLo;
      tLo = (v6l ^ v10l) >>> 0; tHi = (v6h ^ v10h) >>> 0;
      v6l = ((tLo >>> 24) | (tHi << 8)) >>> 0; v6h = ((tHi >>> 24) | (tLo << 8)) >>> 0;
      idx = BLAKE2B_SIGMA[r + 5]!;
      sLo = (v2l + v6l) >>> 0; sHi = (v2h + v6h + (sLo < v2l ? 1 : 0)) >>> 0;
      v2l = (sLo + mLo[idx]!) >>> 0; v2h = (sHi + mHi[idx]! + (v2l < sLo ? 1 : 0)) >>> 0;
      tLo = (v14l ^ v2l) >>> 0; tHi = (v14h ^ v2h) >>> 0;
      v14l = ((tLo >>> 16) | (tHi << 16)) >>> 0; v14h = ((tHi >>> 16) | (tLo << 16)) >>> 0;
      sLo = (v10l + v14l) >>> 0; v10h = (v10h + v14h + (sLo < v10l ? 1 : 0)) >>> 0; v10l = sLo;
      tLo = (v6l ^ v10l) >>> 0; tHi = (v6h ^ v10h) >>> 0;
      v6l = ((tLo << 1) | (tHi >>> 31)) >>> 0; v6h = ((tHi << 1) | (tLo >>> 31)) >>> 0;

      // Column 3: (3, 7, 11, 15)
      idx = BLAKE2B_SIGMA[r + 6]!;
      sLo = (v3l + v7l) >>> 0; sHi = (v3h + v7h + (sLo < v3l ? 1 : 0)) >>> 0;
      v3l = (sLo + mLo[idx]!) >>> 0; v3h = (sHi + mHi[idx]! + (v3l < sLo ? 1 : 0)) >>> 0;
      tLo = (v15l ^ v3l) >>> 0; tHi = (v15h ^ v3h) >>> 0; v15l = tHi; v15h = tLo;
      sLo = (v11l + v15l) >>> 0; v11h = (v11h + v15h + (sLo < v11l ? 1 : 0)) >>> 0; v11l = sLo;
      tLo = (v7l ^ v11l) >>> 0; tHi = (v7h ^ v11h) >>> 0;
      v7l = ((tLo >>> 24) | (tHi << 8)) >>> 0; v7h = ((tHi >>> 24) | (tLo << 8)) >>> 0;
      idx = BLAKE2B_SIGMA[r + 7]!;
      sLo = (v3l + v7l) >>> 0; sHi = (v3h + v7h + (sLo < v3l ? 1 : 0)) >>> 0;
      v3l = (sLo + mLo[idx]!) >>> 0; v3h = (sHi + mHi[idx]! + (v3l < sLo ? 1 : 0)) >>> 0;
      tLo = (v15l ^ v3l) >>> 0; tHi = (v15h ^ v3h) >>> 0;
      v15l = ((tLo >>> 16) | (tHi << 16)) >>> 0; v15h = ((tHi >>> 16) | (tLo << 16)) >>> 0;
      sLo = (v11l + v15l) >>> 0; v11h = (v11h + v15h + (sLo < v11l ? 1 : 0)) >>> 0; v11l = sLo;
      tLo = (v7l ^ v11l) >>> 0; tHi = (v7h ^ v11h) >>> 0;
      v7l = ((tLo << 1) | (tHi >>> 31)) >>> 0; v7h = ((tHi << 1) | (tLo >>> 31)) >>> 0;

      // Diagonal 0: (0, 5, 10, 15)
      idx = BLAKE2B_SIGMA[r + 8]!;
      sLo = (v0l + v5l) >>> 0; sHi = (v0h + v5h + (sLo < v0l ? 1 : 0)) >>> 0;
      v0l = (sLo + mLo[idx]!) >>> 0; v0h = (sHi + mHi[idx]! + (v0l < sLo ? 1 : 0)) >>> 0;
      tLo = (v15l ^ v0l) >>> 0; tHi = (v15h ^ v0h) >>> 0; v15l = tHi; v15h = tLo;
      sLo = (v10l + v15l) >>> 0; v10h = (v10h + v15h + (sLo < v10l ? 1 : 0)) >>> 0; v10l = sLo;
      tLo = (v5l ^ v10l) >>> 0; tHi = (v5h ^ v10h) >>> 0;
      v5l = ((tLo >>> 24) | (tHi << 8)) >>> 0; v5h = ((tHi >>> 24) | (tLo << 8)) >>> 0;
      idx = BLAKE2B_SIGMA[r + 9]!;
      sLo = (v0l + v5l) >>> 0; sHi = (v0h + v5h + (sLo < v0l ? 1 : 0)) >>> 0;
      v0l = (sLo + mLo[idx]!) >>> 0; v0h = (sHi + mHi[idx]! + (v0l < sLo ? 1 : 0)) >>> 0;
      tLo = (v15l ^ v0l) >>> 0; tHi = (v15h ^ v0h) >>> 0;
      v15l = ((tLo >>> 16) | (tHi << 16)) >>> 0; v15h = ((tHi >>> 16) | (tLo << 16)) >>> 0;
      sLo = (v10l + v15l) >>> 0; v10h = (v10h + v15h + (sLo < v10l ? 1 : 0)) >>> 0; v10l = sLo;
      tLo = (v5l ^ v10l) >>> 0; tHi = (v5h ^ v10h) >>> 0;
      v5l = ((tLo << 1) | (tHi >>> 31)) >>> 0; v5h = ((tHi << 1) | (tLo >>> 31)) >>> 0;

      // Diagonal 1: (1, 6, 11, 12)
      idx = BLAKE2B_SIGMA[r + 10]!;
      sLo = (v1l + v6l) >>> 0; sHi = (v1h + v6h + (sLo < v1l ? 1 : 0)) >>> 0;
      v1l = (sLo + mLo[idx]!) >>> 0; v1h = (sHi + mHi[idx]! + (v1l < sLo ? 1 : 0)) >>> 0;
      tLo = (v12l ^ v1l) >>> 0; tHi = (v12h ^ v1h) >>> 0; v12l = tHi; v12h = tLo;
      sLo = (v11l + v12l) >>> 0; v11h = (v11h + v12h + (sLo < v11l ? 1 : 0)) >>> 0; v11l = sLo;
      tLo = (v6l ^ v11l) >>> 0; tHi = (v6h ^ v11h) >>> 0;
      v6l = ((tLo >>> 24) | (tHi << 8)) >>> 0; v6h = ((tHi >>> 24) | (tLo << 8)) >>> 0;
      idx = BLAKE2B_SIGMA[r + 11]!;
      sLo = (v1l + v6l) >>> 0; sHi = (v1h + v6h + (sLo < v1l ? 1 : 0)) >>> 0;
      v1l = (sLo + mLo[idx]!) >>> 0; v1h = (sHi + mHi[idx]! + (v1l < sLo ? 1 : 0)) >>> 0;
      tLo = (v12l ^ v1l) >>> 0; tHi = (v12h ^ v1h) >>> 0;
      v12l = ((tLo >>> 16) | (tHi << 16)) >>> 0; v12h = ((tHi >>> 16) | (tLo << 16)) >>> 0;
      sLo = (v11l + v12l) >>> 0; v11h = (v11h + v12h + (sLo < v11l ? 1 : 0)) >>> 0; v11l = sLo;
      tLo = (v6l ^ v11l) >>> 0; tHi = (v6h ^ v11h) >>> 0;
      v6l = ((tLo << 1) | (tHi >>> 31)) >>> 0; v6h = ((tHi << 1) | (tLo >>> 31)) >>> 0;

      // Diagonal 2: (2, 7, 8, 13)
      idx = BLAKE2B_SIGMA[r + 12]!;
      sLo = (v2l + v7l) >>> 0; sHi = (v2h + v7h + (sLo < v2l ? 1 : 0)) >>> 0;
      v2l = (sLo + mLo[idx]!) >>> 0; v2h = (sHi + mHi[idx]! + (v2l < sLo ? 1 : 0)) >>> 0;
      tLo = (v13l ^ v2l) >>> 0; tHi = (v13h ^ v2h) >>> 0; v13l = tHi; v13h = tLo;
      sLo = (v8l + v13l) >>> 0; v8h = (v8h + v13h + (sLo < v8l ? 1 : 0)) >>> 0; v8l = sLo;
      tLo = (v7l ^ v8l) >>> 0; tHi = (v7h ^ v8h) >>> 0;
      v7l = ((tLo >>> 24) | (tHi << 8)) >>> 0; v7h = ((tHi >>> 24) | (tLo << 8)) >>> 0;
      idx = BLAKE2B_SIGMA[r + 13]!;
      sLo = (v2l + v7l) >>> 0; sHi = (v2h + v7h + (sLo < v2l ? 1 : 0)) >>> 0;
      v2l = (sLo + mLo[idx]!) >>> 0; v2h = (sHi + mHi[idx]! + (v2l < sLo ? 1 : 0)) >>> 0;
      tLo = (v13l ^ v2l) >>> 0; tHi = (v13h ^ v2h) >>> 0;
      v13l = ((tLo >>> 16) | (tHi << 16)) >>> 0; v13h = ((tHi >>> 16) | (tLo << 16)) >>> 0;
      sLo = (v8l + v13l) >>> 0; v8h = (v8h + v13h + (sLo < v8l ? 1 : 0)) >>> 0; v8l = sLo;
      tLo = (v7l ^ v8l) >>> 0; tHi = (v7h ^ v8h) >>> 0;
      v7l = ((tLo << 1) | (tHi >>> 31)) >>> 0; v7h = ((tHi << 1) | (tLo >>> 31)) >>> 0;

      // Diagonal 3: (3, 4, 9, 14)
      idx = BLAKE2B_SIGMA[r + 14]!;
      sLo = (v3l + v4l) >>> 0; sHi = (v3h + v4h + (sLo < v3l ? 1 : 0)) >>> 0;
      v3l = (sLo + mLo[idx]!) >>> 0; v3h = (sHi + mHi[idx]! + (v3l < sLo ? 1 : 0)) >>> 0;
      tLo = (v14l ^ v3l) >>> 0; tHi = (v14h ^ v3h) >>> 0; v14l = tHi; v14h = tLo;
      sLo = (v9l + v14l) >>> 0; v9h = (v9h + v14h + (sLo < v9l ? 1 : 0)) >>> 0; v9l = sLo;
      tLo = (v4l ^ v9l) >>> 0; tHi = (v4h ^ v9h) >>> 0;
      v4l = ((tLo >>> 24) | (tHi << 8)) >>> 0; v4h = ((tHi >>> 24) | (tLo << 8)) >>> 0;
      idx = BLAKE2B_SIGMA[r + 15]!;
      sLo = (v3l + v4l) >>> 0; sHi = (v3h + v4h + (sLo < v3l ? 1 : 0)) >>> 0;
      v3l = (sLo + mLo[idx]!) >>> 0; v3h = (sHi + mHi[idx]! + (v3l < sLo ? 1 : 0)) >>> 0;
      tLo = (v14l ^ v3l) >>> 0; tHi = (v14h ^ v3h) >>> 0;
      v14l = ((tLo >>> 16) | (tHi << 16)) >>> 0; v14h = ((tHi >>> 16) | (tLo << 16)) >>> 0;
      sLo = (v9l + v14l) >>> 0; v9h = (v9h + v14h + (sLo < v9l ? 1 : 0)) >>> 0; v9l = sLo;
      tLo = (v4l ^ v9l) >>> 0; tHi = (v4h ^ v9h) >>> 0;
      v4l = ((tLo << 1) | (tHi >>> 31)) >>> 0; v4h = ((tHi << 1) | (tLo >>> 31)) >>> 0;
    }

    hLo[0] = (hLo[0]! ^ v0l ^ v8l) >>> 0; hHi[0] = (hHi[0]! ^ v0h ^ v8h) >>> 0;
    hLo[1] = (hLo[1]! ^ v1l ^ v9l) >>> 0; hHi[1] = (hHi[1]! ^ v1h ^ v9h) >>> 0;
    hLo[2] = (hLo[2]! ^ v2l ^ v10l) >>> 0; hHi[2] = (hHi[2]! ^ v2h ^ v10h) >>> 0;
    hLo[3] = (hLo[3]! ^ v3l ^ v11l) >>> 0; hHi[3] = (hHi[3]! ^ v3h ^ v11h) >>> 0;
    hLo[4] = (hLo[4]! ^ v4l ^ v12l) >>> 0; hHi[4] = (hHi[4]! ^ v4h ^ v12h) >>> 0;
    hLo[5] = (hLo[5]! ^ v5l ^ v13l) >>> 0; hHi[5] = (hHi[5]! ^ v5h ^ v13h) >>> 0;
    hLo[6] = (hLo[6]! ^ v6l ^ v14l) >>> 0; hHi[6] = (hHi[6]! ^ v6h ^ v14h) >>> 0;
    hLo[7] = (hLo[7]! ^ v7l ^ v15l) >>> 0; hHi[7] = (hHi[7]! ^ v7h ^ v15h) >>> 0;
  }
}

export function createBlake2b512(): Blake2b512 {
  return new Blake2b512();
}

function invalid(message: string): Error {
  return Object.assign(new Error(`MINISIGN_SIGNATURE_INVALID: ${message}`), {code: 'MINISIGN_SIGNATURE_INVALID'});
}

function decodeBase64(value: string, code = 'MINISIGN_ENVELOPE_INVALID'): Buffer {
  const normalized = value.trim();
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/u.test(normalized) || normalized.length % 4 !== 0) {
    throw Object.assign(new Error(code), {code});
  }
  return Buffer.from(normalized, 'base64');
}

/** Decode the outer Base64 used by the archived Tauri config and `.sig` files. */
export function decodeMinisignEnvelope(value: string): string {
  return decodeBase64(value, 'MINISIGN_ENVELOPE_INVALID').toString('utf8');
}

function publicKey(text: string): {readonly id: Buffer; readonly key: ReturnType<typeof createPublicKey>} {
  const lines = text.trimEnd().split(/\r?\n/u);
  if (lines.length !== 2 || !lines[0]?.startsWith('untrusted comment: minisign public key')) throw invalid('invalid public key envelope');
  const bytes = decodeBase64(lines[1]!, 'MINISIGN_PUBLIC_KEY_INVALID');
  if (bytes.length !== PUBLIC_KEY_BYTES || !bytes.subarray(0, 2).equals(PUBLIC_KEY_ALGORITHM)) throw invalid('invalid public key bytes');
  const id = bytes.subarray(2, 10);
  const raw = bytes.subarray(10);
  return {id: Buffer.from(id), key: createPublicKey({format: 'der', type: 'spki', key: Buffer.concat([ED25519_SPKI_PREFIX, raw])})};
}

function signature(text: string): {
  readonly algorithm: MinisignDigestAlgorithm;
  readonly id: Buffer;
  readonly signature: Buffer;
  readonly trusted: string;
  readonly trustedSignature: Buffer;
} {
  const lines = text.trimEnd().split(/\r?\n/u);
  if (lines.length !== 4 || !lines[0]?.startsWith('untrusted comment: signature from minisign secret key')
    || !lines[2]?.startsWith('trusted comment: ')) throw invalid('invalid signature envelope');
  const bytes = decodeBase64(lines[1]!, 'MINISIGN_SIGNATURE_INVALID');
  if (bytes.length !== SIGNATURE_BYTES) throw invalid('invalid signature bytes');
  const algPrefix = bytes.subarray(0, 2);
  let algorithm: MinisignDigestAlgorithm;
  if (algPrefix.equals(SIGNATURE_ALGORITHM)) algorithm = 'blake2b512';
  else if (algPrefix.equals(SIGNATURE_ALGORITHM_SHA512)) algorithm = 'sha512';
  else throw invalid('invalid signature bytes');
  const trustedSignature = decodeBase64(lines[3]!, 'MINISIGN_SIGNATURE_INVALID');
  if (trustedSignature.length !== 64) throw invalid('invalid trusted comment signature');
  return {algorithm, id: Buffer.from(bytes.subarray(2, 10)), signature: Buffer.from(bytes.subarray(10)), trusted: lines[2].slice('trusted comment: '.length), trustedSignature};
}

/** Return the prehash digest algorithm declared by a signature envelope. */
export function signatureDigestAlgorithm(signatureEnvelope: string): MinisignDigestAlgorithm {
  return signature(decodeMinisignEnvelope(signatureEnvelope)).algorithm;
}

/** Verify a prehashed Ed25519 signature from a precomputed 64-byte digest. */
export function verifyMinisignDigest(
  digest: Buffer,
  publicKeyEnvelope: string,
  signatureEnvelope: string,
  expectedAlgorithm?: MinisignDigestAlgorithm,
): void {
  if (digest.length !== 64) throw invalid('invalid prehashed digest length');
  const publicKeyText = decodeMinisignEnvelope(publicKeyEnvelope);
  const signatureText = decodeMinisignEnvelope(signatureEnvelope);
  const publicKeyValue = publicKey(publicKeyText);
  const signatureValue = signature(signatureText);
  if (expectedAlgorithm !== undefined && signatureValue.algorithm !== expectedAlgorithm) {
    throw invalid(`unexpected signature digest algorithm: ${signatureValue.algorithm}`);
  }
  if (!signatureValue.id.equals(publicKeyValue.id)) throw invalid('signature key id does not match trusted public key');
  if (!verify(null, digest, publicKeyValue.key, signatureValue.signature)) throw invalid('archive signature verification failed');
  const trustedMessage = Buffer.concat([signatureValue.signature, Buffer.from(signatureValue.trusted, 'utf8')]);
  if (!verify(null, trustedMessage, publicKeyValue.key, signatureValue.trustedSignature)) throw invalid('trusted comment verification failed');
}

/** Verify a prehashed Ed25519 signature and its trusted comment. */
export function verifyMinisign(archive: Uint8Array, publicKeyEnvelope: string, signatureEnvelope: string): void {
  const alg = signatureDigestAlgorithm(signatureEnvelope);
  const digest = alg === 'sha512'
    ? createHash('sha512').update(archive).digest()
    : createBlake2b512().update(archive).digest();
  verifyMinisignDigest(digest, publicKeyEnvelope, signatureEnvelope, alg);
}
