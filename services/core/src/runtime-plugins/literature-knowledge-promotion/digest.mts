import {createHash} from 'node:crypto';
import type {KnowledgeValidationInputV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';

type Sha256 = Extract<KnowledgeValidationInputV1, {kind: 'identitySnapshot'}>['snapshotSha256'];

function isSha256(value: readonly number[]): value is Sha256 {
  return value.length === 32 && value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255);
}

/** Same original bytes and SHA-256; expose the SDK's fixed 32-byte observation. */
export function sha256(value: string | Uint8Array): Sha256 {
  const bytes = Array.from(createHash('sha256').update(value).digest());
  if (!isSha256(bytes)) throw new TypeError('SHA-256 must produce 32 bytes');
  return bytes;
}
