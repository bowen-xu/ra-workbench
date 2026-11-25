import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyMinisign} from './minisign-verify.mts';

// Public vector from minisign-verify 0.2.5 (MIT). It contains no production key material.
const publicKey = Buffer.from('untrusted comment: minisign public key\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n').toString('base64');
// Keep the full trusted signature separate so the fixture remains readable and exact.
const validSignature = Buffer.from(`untrusted comment: signature from minisign secret key
RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=
trusted comment: timestamp:1556193335\tfile:test
y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==
`).toString('base64');

test('verifies the archived Minisign prehashed vector and trusted comment', () => {
  verifyMinisign(Buffer.from('test'), publicKey, validSignature);
});

test('rejects a changed archive', () => {
  assert.throws(() => verifyMinisign(Buffer.from('Test'), publicKey, validSignature), /MINISIGN_SIGNATURE_INVALID/u);
});

test('rejects a changed trusted comment', () => {
  const changed = Buffer.from(Buffer.from(validSignature, 'base64').toString('utf8').replace('1556193335', '1556193336')).toString('base64');
  assert.throws(() => verifyMinisign(Buffer.from('test'), publicKey, changed), /MINISIGN_SIGNATURE_INVALID/u);
});

test('rejects a different public key', () => {
  const changed = Buffer.from(Buffer.from(publicKey, 'base64').toString('utf8').replace('RWQf6L', 'RWQe6L')).toString('base64');
  assert.throws(() => verifyMinisign(Buffer.from('test'), changed, validSignature), /MINISIGN_SIGNATURE_INVALID/u);
});

test('rejects malformed outer envelopes', () => {
  assert.throws(() => verifyMinisign(Buffer.from('test'), 'invalid!', validSignature), /MINISIGN_ENVELOPE_INVALID/u);
  assert.throws(() => verifyMinisign(Buffer.from('test'), publicKey, Buffer.from('invalid!').toString('base64')), /MINISIGN_SIGNATURE_INVALID/u);
});
