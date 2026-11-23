import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';

export interface HashFileTaskInput {readonly filename: string}
export interface HashFileTaskOutput {readonly sha256: string; readonly byteSize: string}

/** Physical file hashing producer; loaded only by node-runtime's CPU worker. */
export async function hashFile(input: HashFileTaskInput): Promise<HashFileTaskOutput> {
  const file = await open(input.filename, 'r');
  try {
    const size = (await file.stat({bigint: true})).size, hash = createHash('sha256'), buffer = Buffer.alloc(64 * 1024);
    for (;;) {
      const {bytesRead} = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return {sha256: hash.digest('hex'), byteSize: size.toString()};
  } finally {await file.close().catch(() => {});}
}
