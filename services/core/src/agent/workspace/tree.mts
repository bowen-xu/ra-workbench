// Original workspace/tree.rs, c54f796: no-follow bounded tree capture rejects foreign devices, hard links and non-files.
import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { validateFiles, validatePath, MAX_FILES, MAX_FILE_BYTES, MAX_WORKSPACE_BYTES, type FileVersion, type WorkspaceFile } from '@research-assistant/agent-core/workspace';
import { Directory } from '../instructions/directory.mts';
import { LeaseError as E } from '../workspace.mts';
import * as storage from './storage.mts';

export function version(bytes: Uint8Array, executable: boolean): FileVersion {
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    byte_size: BigInt(bytes.length),
    executable,
  };
}

export async function scan(root: Directory): Promise<WorkspaceFile[]> {
  const files: WorkspaceFile[] = [];
  const budget = { value: 20000 };
  const total = { value: 0n };
  await collect(root, '', files, budget, total);
  try {
    validateFiles(files);
  } catch (cause) {
    throw E.from(cause);
  }
  return files;
}

async function collect(root: Directory, prefix: string, files: WorkspaceFile[], budget: {
  value: number;
}, total: {
  value: bigint;
}): Promise<void> {
  try {
    for (const [raw, kind] of await storage.entries(root, budget)) {
      let name;
      try {
        name = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      } catch {
        throw new E('Invalid');
      }
      const path = prefix === '' ? name : `${prefix}/${name}`;
      try {
        validatePath(path);
      } catch (cause) {
        throw E.from(cause);
      }
      if (kind === 'Directory') {
        const child = await root.child(raw);
        try {
          if ((await child.identity())[0] !== (await root.identity())[0]) {
            throw new E('Invalid');
          }
          await collect(child, path, files, budget, total);
        } finally {
          await child.close();
        }
      } else if (kind === 'File') {
        if (files.length >= MAX_FILES)
          throw new E('Budget');
        const file = await root.configFile(name);
        if (file === null)
          throw new E('Conflict');
        try {
          const metadata = await file.stat({ bigint: true }) as BigIntStats;
          if (metadata.nlink !== 1n)
            throw new E('Invalid');
          if (metadata.size > MAX_FILE_BYTES)
            throw new E('Budget');
          const hash = createHash('sha256');
          let size = 0n;
          const buffer = Buffer.alloc(65536);
          for (;;) {
            const { bytesRead: n } = await file.read(buffer, 0, buffer.length, null);
            if (n === 0)
              break;
            size += BigInt(n);
            total.value += BigInt(n);
            if (size > MAX_FILE_BYTES || total.value > MAX_WORKSPACE_BYTES)
              throw new E('Budget');
            hash.update(buffer.subarray(0, n));
          }
          files.push({
            path,
            version: {
              sha256: hash.digest('hex'),
              byte_size: size,
              executable: (metadata.mode & 73n) !== 0n,
            },
          });
        } finally {
          await file.close();
        }
      } else {
        throw new E('Invalid');
      }
    }
  } catch (cause) {
    throw E.from(cause);
  }
}
