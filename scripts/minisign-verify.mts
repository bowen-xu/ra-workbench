import {createHash, createPublicKey, verify} from 'node:crypto';

const PUBLIC_KEY_BYTES = 42;
const SIGNATURE_BYTES = 74;
const PUBLIC_KEY_ALGORITHM = Buffer.from('Ed', 'ascii');
const SIGNATURE_ALGORITHM = Buffer.from('ED', 'ascii');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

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

/** Verify an archived Minisign prehashed signature and its trusted comment. */
export function verifyMinisign(archive: Uint8Array, publicKeyEnvelope: string, signatureEnvelope: string): void {
  const publicKeyText = decodeMinisignEnvelope(publicKeyEnvelope);
  const signatureText = decodeMinisignEnvelope(signatureEnvelope);
  const publicKeyValue = publicKey(publicKeyText);
  const signatureValue = signature(signatureText);
  if (!signatureValue.id.equals(publicKeyValue.id)) throw invalid('signature key id does not match trusted public key');
  const digest = createHash('blake2b512').update(archive).digest();
  if (!verify(null, digest, publicKeyValue.key, signatureValue.signature)) throw invalid('archive signature verification failed');
  const trustedMessage = Buffer.concat([signatureValue.signature, Buffer.from(signatureValue.trusted, 'utf8')]);
  if (!verify(null, trustedMessage, publicKeyValue.key, signatureValue.trustedSignature)) throw invalid('trusted comment verification failed');
}
