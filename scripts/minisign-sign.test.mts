import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync} from 'node:crypto';
import test from 'node:test';
import {signMinisignBytes} from './minisign-sign.mts';
import {verifyMinisign} from './minisign-verify.mts';

test('signs and verifies bytes with an unencrypted Minisign keypair envelope', () => {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const spki = publicKey.export({format: 'der', type: 'spki'});
  const pkcs8 = privateKey.export({format: 'der', type: 'pkcs8'});
  const rawPub = spki.subarray(spki.length - 32);
  const rawSeed = pkcs8.subarray(pkcs8.length - 32);
  const keyId = Buffer.from('0102030405060708', 'hex');

  const pubPayload = Buffer.concat([Buffer.from('Ed', 'ascii'), keyId, rawPub]);
  const pubEnvelope = Buffer.from(
    `untrusted comment: minisign public key: ${keyId.toString('hex').toUpperCase()}\n${pubPayload.toString('base64')}\n`,
    'utf8',
  ).toString('base64');

  const secret64 = Buffer.concat([rawSeed, rawPub]);
  const checksum = createHash('blake2b512').update(Buffer.from('Ed', 'ascii')).update(keyId).update(secret64).digest().subarray(0, 32);
  const keyBytes = Buffer.concat([
    Buffer.from('Ed', 'ascii'),
    Buffer.from('\0\0', 'ascii'),
    Buffer.from('B2', 'ascii'),
    Buffer.alloc(32),
    Buffer.alloc(8),
    Buffer.alloc(8),
    keyId,
    secret64,
    checksum,
  ]);
  const secretEnvelope = Buffer.from(
    `untrusted comment: minisign encrypted secret key\n${keyBytes.toString('base64')}\n`,
    'utf8',
  ).toString('base64');

  const archive = Buffer.from('synthetic-dmg-payload-for-minisign-roundtrip');
  const sig = signMinisignBytes(archive, secretEnvelope, pubEnvelope, {filename: 'Research Assistant-0.8.1-arm64.dmg'});
  assert.doesNotThrow(() => verifyMinisign(archive, pubEnvelope, sig));
  assert.throws(() => verifyMinisign(Buffer.from('tampered'), pubEnvelope, sig), /MINISIGN_SIGNATURE_INVALID/);
});
