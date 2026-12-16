import {createHash, createPrivateKey, scryptSync, sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {decodeMinisignEnvelope, verifyMinisign, type MinisignDigestAlgorithm} from './minisign-verify.mts';

const SECRET_KEY_BYTES = 158;
const SIGNATURE_ALGORITHM_ED = Buffer.from('Ed', 'ascii');
const SIGNATURE_ALGORITHM_PREHASH = Buffer.from('ED', 'ascii');
const SIGNATURE_ALGORITHM_SHA512 = Buffer.from('S5', 'ascii');
const KDF_SCRYPT = Buffer.from('Sc', 'ascii');
const KDF_NONE = Buffer.from('\0\0', 'ascii');
const CHECKSUM_BLAKE2B = Buffer.from('B2', 'ascii');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function invalid(message: string): Error {
  return Object.assign(new Error(`MINISIGN_SIGN_INVALID: ${message}`), {code: 'MINISIGN_SIGN_INVALID'});
}

function decodeSecretKeyText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('untrusted comment:')) return trimmed;
  return decodeMinisignEnvelope(trimmed);
}

/**
 * Derive scrypt parameters `(N, r, p)` from Minisign's `(opslimit, memlimit)`
 * following libsodium's `crypto_pwhash_scryptsalsa208sha256` mapping.
 */
function scryptParameters(opslimit: bigint, memlimit: bigint): {readonly N: number; readonly r: number; readonly p: number} {
  if (opslimit <= 0n || memlimit <= 0n) throw invalid('invalid scrypt limits');
  let ops = opslimit;
  if (ops < 32768n) ops = 32768n;
  let r = 8;
  let nLog2 = 1;
  let p = 1;
  if (ops < memlimit / 32n) {
    p = 1;
    const maxN = ops / (BigInt(r) * 4n);
    while ((1n << BigInt(nLog2)) <= maxN / 2n && nLog2 < 63) nLog2 += 1;
  } else {
    const maxN = memlimit / (BigInt(r) * 128n);
    while ((1n << BigInt(nLog2)) <= maxN / 2n && nLog2 < 63) nLog2 += 1;
    const maxRp = (ops / 4n) / (1n << BigInt(nLog2));
    p = Number(maxRp / BigInt(r));
    if (p < 1) p = 1;
  }
  const N = Number(1n << BigInt(nLog2));
  if (!Number.isSafeInteger(N) || N < 2) throw invalid('unsupported scrypt cost');
  return {N, r, p};
}

function parsePublicKeyEnvelope(envelope: string): {readonly keyId: Buffer; readonly rawPublicKey: Buffer} {
  const text = decodeMinisignEnvelope(envelope);
  const lines = text.trimEnd().split(/\r?\n/u);
  if (lines.length !== 2 || !lines[0]?.startsWith('untrusted comment: minisign public key')) throw invalid('invalid public key envelope');
  const bytes = Buffer.from(lines[1]!.trim(), 'base64');
  if (bytes.length !== 42 || !bytes.subarray(0, 2).equals(SIGNATURE_ALGORITHM_ED)) throw invalid('invalid public key bytes');
  return {keyId: Buffer.from(bytes.subarray(2, 10)), rawPublicKey: Buffer.from(bytes.subarray(10, 42))};
}

function parseSecretKey(
  text: string,
  expectedPublic: {readonly keyId: Buffer; readonly rawPublicKey: Buffer},
  password: string,
): {readonly keyId: Buffer; readonly seed: Buffer} {
  const lines = text.trimEnd().split(/\r?\n/u);
  if (lines.length !== 2 || !lines[0]?.startsWith('untrusted comment:')) throw invalid('invalid secret key format');
  const bytes = Buffer.from(lines[1]!.trim(), 'base64');
  if (bytes.length !== SECRET_KEY_BYTES) throw invalid('unexpected secret key byte length');
  const sigAlg = bytes.subarray(0, 2);
  const kdfAlg = bytes.subarray(2, 4);
  const chkAlg = bytes.subarray(4, 6);
  if (!sigAlg.equals(SIGNATURE_ALGORITHM_ED) || !chkAlg.equals(CHECKSUM_BLAKE2B)) throw invalid('unsupported secret key algorithm');
  const salt = bytes.subarray(6, 38);
  const opslimit = bytes.readBigUInt64LE(38);
  const memlimit = bytes.readBigUInt64LE(46);
  const box = Buffer.from(bytes.subarray(54, 158));

  if (kdfAlg.equals(KDF_SCRYPT)) {
    const {N, r, p} = scryptParameters(opslimit, memlimit);
    const maxmem = Math.max(128 * N * r * 2, Number(memlimit) * 2, 64 * 1024 * 1024);
    const stream = scryptSync(Buffer.from(password, 'utf8'), salt, box.length, {N, r, p, maxmem});
    for (let i = 0; i < box.length; i += 1) box[i] = box[i]! ^ stream[i]!;
  } else if (!kdfAlg.equals(KDF_NONE)) {
    throw invalid('unsupported secret key kdf');
  }

  const keyId = Buffer.from(box.subarray(0, 8));
  const secretKey = box.subarray(8, 72);
  if (!keyId.equals(expectedPublic.keyId) || !secretKey.subarray(32, 64).equals(expectedPublic.rawPublicKey)) {
    throw invalid('secret key does not match trusted public key or password is incorrect');
  }
  return {keyId, seed: Buffer.from(secretKey.subarray(0, 32))};
}

/**
 * Sign archive bytes with a local Minisign secret key (Tauri-compatible outer
 * Base64 envelope) and immediately verify against the matching public key.
 */
export function signMinisignBytes(
  archive: Uint8Array,
  secretKeyRaw: string,
  publicKeyEnvelope: string,
  options: {
    readonly filename?: string;
    readonly password?: string;
    readonly timestampSeconds?: number;
    readonly digestAlgorithm?: MinisignDigestAlgorithm;
  } = {},
): string {
  const expectedPublic = parsePublicKeyEnvelope(publicKeyEnvelope);
  const {keyId, seed} = parseSecretKey(decodeSecretKeyText(secretKeyRaw), expectedPublic, options.password ?? '');
  const privateKey = createPrivateKey({format: 'der', type: 'pkcs8', key: Buffer.concat([ED25519_PKCS8_PREFIX, seed])});
  const digestAlgorithm: MinisignDigestAlgorithm = options.digestAlgorithm ?? 'sha512';
  const digest = createHash(digestAlgorithm).update(archive).digest();
  const signatureBytes = sign(null, digest, privateKey);
  const algPrefix = digestAlgorithm === 'sha512' ? SIGNATURE_ALGORITHM_SHA512 : SIGNATURE_ALGORITHM_PREHASH;
  const payload = Buffer.concat([algPrefix, keyId, signatureBytes]);
  const timestamp = options.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const fileLabel = options.filename ? path.basename(options.filename) : 'archive';
  const trustedComment = digestAlgorithm === 'sha512'
    ? `timestamp:${timestamp}\tfile:${fileLabel}\tsha512`
    : `timestamp:${timestamp}\tfile:${fileLabel}\tprehashed`;
  const globalSignature = sign(null, Buffer.concat([signatureBytes, Buffer.from(trustedComment, 'utf8')]), privateKey);
  const keyIdHex = keyId.toString('hex').toUpperCase();
  const signatureText = [
    `untrusted comment: signature from minisign secret key: ${keyIdHex}`,
    payload.toString('base64'),
    `trusted comment: ${trustedComment}`,
    globalSignature.toString('base64'),
    '',
  ].join('\n');
  const envelope = Buffer.from(signatureText, 'utf8').toString('base64');
  // Always cryptographically verify before returning.
  verifyMinisign(archive, publicKeyEnvelope, envelope);
  return envelope;
}

export async function signMinisignFile(
  archivePath: string,
  secretKeyPath: string,
  publicKeyPath: string,
  password = '',
): Promise<{readonly signature: string; readonly publicKey: string}> {
  const [archive, secretKeyRaw, publicKeyRaw] = await Promise.all([
    readFile(archivePath),
    readFile(secretKeyPath, 'utf8'),
    readFile(publicKeyPath, 'utf8'),
  ]);
  const publicKey = publicKeyRaw.trim();
  const signature = signMinisignBytes(archive, secretKeyRaw, publicKey, {filename: path.basename(archivePath), password});
  return {signature, publicKey};
}
