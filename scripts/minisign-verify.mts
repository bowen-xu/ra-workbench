import {createPublicKey, verify} from 'node:crypto';

const PUBLIC_KEY_BYTES = 42;
const SIGNATURE_BYTES = 74;
const PUBLIC_KEY_ALGORITHM = Buffer.from('Ed', 'ascii');
const SIGNATURE_ALGORITHM = Buffer.from('ED', 'ascii');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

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
  private readonly vLo = new Uint32Array(16);
  private readonly vHi = new Uint32Array(16);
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
    const vLo = this.vLo;
    const vHi = this.vHi;
    const mLo = this.mLo;
    const mHi = this.mHi;

    for (let i = 0; i < 8; i += 1) {
      vLo[i] = this.hLo[i]!;
      vHi[i] = this.hHi[i]!;
      vLo[i + 8] = BLAKE2B_IV_LO[i]!;
      vHi[i + 8] = BLAKE2B_IV_HI[i]!;
    }
    vLo[12] = (vLo[12]! ^ this.tLo) >>> 0;
    vHi[12] = (vHi[12]! ^ this.tHi) >>> 0;
    if (isLast) {
      vLo[14] = (~vLo[14]!) >>> 0;
      vHi[14] = (~vHi[14]!) >>> 0;
    }

    for (let i = 0; i < 16; i += 1) {
      const p = base + i * 8;
      mLo[i] = (source[p]! | (source[p + 1]! << 8) | (source[p + 2]! << 16) | (source[p + 3]! << 24)) >>> 0;
      mHi[i] = (source[p + 4]! | (source[p + 5]! << 8) | (source[p + 6]! << 16) | (source[p + 7]! << 24)) >>> 0;
    }

    const mix = (a: number, b: number, c: number, d: number, xIdx: number, yIdx: number): void => {
      let aLo = vLo[a]!, aHi = vHi[a]!;
      let bLo = vLo[b]!, bHi = vHi[b]!;
      let cLo = vLo[c]!, cHi = vHi[c]!;
      let dLo = vLo[d]!, dHi = vHi[d]!;

      // a = a + b + x
      let sLo = (aLo + bLo) >>> 0;
      let sHi = (aHi + bHi + (sLo < aLo ? 1 : 0)) >>> 0;
      const xLo = mLo[xIdx]!, xHi = mHi[xIdx]!;
      aLo = (sLo + xLo) >>> 0;
      aHi = (sHi + xHi + (aLo < sLo ? 1 : 0)) >>> 0;

      // d = rotr(d ^ a, 32)
      let tLo = (dLo ^ aLo) >>> 0;
      let tHi = (dHi ^ aHi) >>> 0;
      dLo = tHi;
      dHi = tLo;

      // c = c + d
      sLo = (cLo + dLo) >>> 0;
      cHi = (cHi + dHi + (sLo < cLo ? 1 : 0)) >>> 0;
      cLo = sLo;

      // b = rotr(b ^ c, 24)
      tLo = (bLo ^ cLo) >>> 0;
      tHi = (bHi ^ cHi) >>> 0;
      bLo = ((tLo >>> 24) | (tHi << 8)) >>> 0;
      bHi = ((tHi >>> 24) | (tLo << 8)) >>> 0;

      // a = a + b + y
      sLo = (aLo + bLo) >>> 0;
      sHi = (aHi + bHi + (sLo < aLo ? 1 : 0)) >>> 0;
      const yLo = mLo[yIdx]!, yHi = mHi[yIdx]!;
      aLo = (sLo + yLo) >>> 0;
      aHi = (sHi + yHi + (aLo < sLo ? 1 : 0)) >>> 0;

      // d = rotr(d ^ a, 16)
      tLo = (dLo ^ aLo) >>> 0;
      tHi = (dHi ^ aHi) >>> 0;
      dLo = ((tLo >>> 16) | (tHi << 16)) >>> 0;
      dHi = ((tHi >>> 16) | (tLo << 16)) >>> 0;

      // c = c + d
      sLo = (cLo + dLo) >>> 0;
      cHi = (cHi + dHi + (sLo < cLo ? 1 : 0)) >>> 0;
      cLo = sLo;

      // b = rotr(b ^ c, 63) == rotl(b ^ c, 1)
      tLo = (bLo ^ cLo) >>> 0;
      tHi = (bHi ^ cHi) >>> 0;
      bLo = ((tLo << 1) | (tHi >>> 31)) >>> 0;
      bHi = ((tHi << 1) | (tLo >>> 31)) >>> 0;

      vLo[a] = aLo; vHi[a] = aHi;
      vLo[b] = bLo; vHi[b] = bHi;
      vLo[c] = cLo; vHi[c] = cHi;
      vLo[d] = dLo; vHi[d] = dHi;
    };

    for (let round = 0; round < 12; round += 1) {
      const r = round * 16;
      mix(0, 4, 8, 12, BLAKE2B_SIGMA[r]!, BLAKE2B_SIGMA[r + 1]!);
      mix(1, 5, 9, 13, BLAKE2B_SIGMA[r + 2]!, BLAKE2B_SIGMA[r + 3]!);
      mix(2, 6, 10, 14, BLAKE2B_SIGMA[r + 4]!, BLAKE2B_SIGMA[r + 5]!);
      mix(3, 7, 11, 15, BLAKE2B_SIGMA[r + 6]!, BLAKE2B_SIGMA[r + 7]!);
      mix(0, 5, 10, 15, BLAKE2B_SIGMA[r + 8]!, BLAKE2B_SIGMA[r + 9]!);
      mix(1, 6, 11, 12, BLAKE2B_SIGMA[r + 10]!, BLAKE2B_SIGMA[r + 11]!);
      mix(2, 7, 8, 13, BLAKE2B_SIGMA[r + 12]!, BLAKE2B_SIGMA[r + 13]!);
      mix(3, 4, 9, 14, BLAKE2B_SIGMA[r + 14]!, BLAKE2B_SIGMA[r + 15]!);
    }

    for (let i = 0; i < 8; i += 1) {
      this.hLo[i] = (this.hLo[i]! ^ vLo[i]! ^ vLo[i + 8]!) >>> 0;
      this.hHi[i] = (this.hHi[i]! ^ vHi[i]! ^ vHi[i + 8]!) >>> 0;
    }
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

function signature(text: string): {readonly id: Buffer; readonly signature: Buffer; readonly trusted: string; readonly trustedSignature: Buffer} {
  const lines = text.trimEnd().split(/\r?\n/u);
  if (lines.length !== 4 || !lines[0]?.startsWith('untrusted comment: signature from minisign secret key')
    || !lines[2]?.startsWith('trusted comment: ')) throw invalid('invalid signature envelope');
  const bytes = decodeBase64(lines[1]!, 'MINISIGN_SIGNATURE_INVALID');
  if (bytes.length !== SIGNATURE_BYTES || !bytes.subarray(0, 2).equals(SIGNATURE_ALGORITHM)) throw invalid('invalid signature bytes');
  const trustedSignature = decodeBase64(lines[3]!, 'MINISIGN_SIGNATURE_INVALID');
  if (trustedSignature.length !== 64) throw invalid('invalid trusted comment signature');
  return {id: Buffer.from(bytes.subarray(2, 10)), signature: Buffer.from(bytes.subarray(10)), trusted: lines[2].slice('trusted comment: '.length), trustedSignature};
}

/** Verify an archived Minisign prehashed signature from a precomputed BLAKE2b-512 digest. */
export function verifyMinisignDigest(digest: Buffer, publicKeyEnvelope: string, signatureEnvelope: string): void {
  if (digest.length !== 64) throw invalid('invalid prehashed blake2b512 digest length');
  const publicKeyText = decodeMinisignEnvelope(publicKeyEnvelope);
  const signatureText = decodeMinisignEnvelope(signatureEnvelope);
  const publicKeyValue = publicKey(publicKeyText);
  const signatureValue = signature(signatureText);
  if (!signatureValue.id.equals(publicKeyValue.id)) throw invalid('signature key id does not match trusted public key');
  if (!verify(null, digest, publicKeyValue.key, signatureValue.signature)) throw invalid('archive signature verification failed');
  const trustedMessage = Buffer.concat([signatureValue.signature, Buffer.from(signatureValue.trusted, 'utf8')]);
  if (!verify(null, trustedMessage, publicKeyValue.key, signatureValue.trustedSignature)) throw invalid('trusted comment verification failed');
}

/** Verify an archived Minisign prehashed signature and its trusted comment. */
export function verifyMinisign(archive: Uint8Array, publicKeyEnvelope: string, signatureEnvelope: string): void {
  const digest = createBlake2b512().update(archive).digest();
  verifyMinisignDigest(digest, publicKeyEnvelope, signatureEnvelope);
}
