// Original workspace/objects.rs, c54f796: immutable proposal bytes, caller holds the AppStore content I/O owner.
import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { MAX_FILE_BYTES, type FileVersion } from '@research-assistant/agent-core/workspace';
import { Directory, NativeFile } from '../instructions/directory.mts';
import { LeaseError } from '../workspace.mts';
import * as storage from './storage.mts';
import type { ReviewContent } from './lease/review.mts';

const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export class ProposalObjects implements AsyncDisposable {
  constructor(readonly root: Directory) { }
  static async open(root: string): Promise<ProposalObjects> {
    return new ProposalObjects(await Directory.root(root));
  }
  async readRegistered(version: FileVersion, relative: string): Promise<Uint8Array> {
    try {
      await this.verifyRegistered(version, relative);
      const [firstName, secondName, fileName] = relative.split('/');
      if (firstName === undefined || secondName === undefined || fileName === undefined) {
        throw new LeaseError('Invalid');
      }
      const first = await this.root.child(firstName);
      try {
        const second = await first.child(secondName);
        try {
          if ((await first.identity())[0] !== (await this.root.identity())[0] || (await second.identity())[0] !== (await this.root.identity())[0]) {
            throw new LeaseError('Invalid');
          }
          const file = await second.configFile(fileName);
          if (file === null)
            throw new LeaseError('Conflict');
          try {
            if ((await file.stat({ bigint: true }) as BigIntStats).nlink !== 1n) {
              throw new LeaseError('Conflict');
            }
            const bytes = await storage.readAtMost(file, version.byte_size + 1n);
            if (BigInt(bytes.length) !== version.byte_size || digest(bytes) !== version.sha256) {
              throw new LeaseError('Conflict');
            }
            return bytes;
          } finally {
            await file.close();
          }
        } finally {
          await second.close();
        }
      } finally {
        await first.close();
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async reviewRegistered(version: FileVersion, relative: string): Promise<ReviewContent> {
    const MAX_TEXT_BYTES = 1024n * 1024n;
    try {
      await this.verifyRegistered(version, relative);
      if (version.byte_size > MAX_TEXT_BYTES)
        return { kind: 'TooLarge' };
      const [firstName, secondName, fileName] = relative.split('/');
      if (firstName === undefined || secondName === undefined || fileName === undefined) {
        throw new LeaseError('Invalid');
      }
      const first = await this.root.child(firstName);
      try {
        const second = await first.child(secondName);
        try {
          if ((await first.identity())[0] !== (await this.root.identity())[0] || (await second.identity())[0] !== (await this.root.identity())[0]) {
            throw new LeaseError('Invalid');
          }
          const file = await second.configFile(fileName);
          if (file === null)
            throw new LeaseError('Conflict');
          try {
            if ((await file.stat({ bigint: true }) as BigIntStats).nlink !== 1n) {
              throw new LeaseError('Conflict');
            }
            const bytes = await storage.readAtMost(file, MAX_TEXT_BYTES + 1n);
            if (BigInt(bytes.length) !== version.byte_size || digest(bytes) !== version.sha256) {
              throw new LeaseError('Conflict');
            }
            if (bytes.includes(0))
              return { kind: 'Binary' };
            try {
              return { kind: 'Text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
            } catch {
              return { kind: 'Binary' };
            }
          } finally {
            await file.close();
          }
        } finally {
          await second.close();
        }
      } finally {
        await first.close();
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async stage(version: FileVersion, bytes: Uint8Array): Promise<string> {
    if (BigInt(bytes.length) > MAX_FILE_BYTES)
      throw new LeaseError('Budget');
    if (version.byte_size !== BigInt(bytes.length) || version.sha256 !== digest(bytes)) {
      throw new LeaseError('Conflict');
    }
    try {
      const sha = version.sha256;
      const first = await this.directory(this.root, sha.slice(0, 2));
      try {
        const second = await this.directory(first, sha.slice(2, 4));
        try {
          const existing = await second.configFile(sha);
          if (existing !== null) {
            await verify(existing, version);
          } else {
            await (await storage.createFile(second, sha, bytes, false)).close();
            const file = await second.configFile(sha);
            if (file === null)
              throw new LeaseError('Conflict');
            await verify(file, version);
          }
          await storage.sync(second);
          await storage.sync(first);
          await storage.sync(this.root);
          return `${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`;
        } finally {
          await second.close();
        }
      } finally {
        await first.close();
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async verifyRegistered(version: FileVersion, relative: string): Promise<void> {
    const sha = version.sha256;
    if (!/^[0-9a-f]{64}$/u.test(sha))
      throw new LeaseError('Invalid');
    const parts = relative.split('/'), name = parts[2];
    if (parts.length !== 3 || parts[0] !== sha.slice(0, 2) || parts[1] !== sha.slice(2, 4) || name === undefined || !(name === sha || name.startsWith(sha) && /^\.[A-Za-z0-9]+$/u.test(name.slice(sha.length)))) {
      throw new LeaseError('Invalid');
    }
    try {
      const first = await this.root.child(parts[0]);
      try {
        const second = await first.child(parts[1]);
        try {
          if ((await first.identity())[0] !== (await this.root.identity())[0] || (await second.identity())[0] !== (await this.root.identity())[0]) {
            throw new LeaseError('Invalid');
          }
          const file = await second.configFile(name);
          if (file === null)
            throw new LeaseError('Conflict');
          await verify(file, version);
          await storage.sync(second);
          await storage.sync(first);
          await storage.sync(this.root);
        } finally {
          await second.close();
        }
      } finally {
        await first.close();
      }
    } catch (cause) {
      throw LeaseError.from(cause);
    }
  }
  async directory(parent: Directory, name: string): Promise<Directory> {
    let child;
    try {
      child = await parent.optionalChild(name) ?? await storage.createDirectory(parent, name);
      if ((await child.identity())[0] !== (await this.root.identity())[0]) {
        throw new LeaseError('Invalid');
      }
      return child;
    } catch (cause) {
      await child?.close();
      throw LeaseError.from(cause);
    }
  }
  close() {
    return this.root.close();
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}

async function verify(file: NativeFile, version: FileVersion): Promise<void> {
  try {
    const metadata = await file.stat({ bigint: true }) as BigIntStats;
    if (metadata.size !== version.byte_size || metadata.nlink !== 1n || version.byte_size > MAX_FILE_BYTES) {
      throw new LeaseError('Conflict');
    }
    let remaining = version.byte_size + 1n, size = 0n;
    const hash = createHash('sha256'), buffer = Buffer.alloc(65536);
    while (remaining > 0n) {
      const length = Number(remaining > BigInt(buffer.length) ? BigInt(buffer.length) : remaining);
      const { bytesRead } = await file.read(buffer, 0, length, null);
      if (bytesRead === 0)
        break;
      size += BigInt(bytesRead);
      remaining -= BigInt(bytesRead);
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (size !== version.byte_size || hash.digest('hex') !== version.sha256) {
      throw new LeaseError('Conflict');
    }
    await file.sync();
  } catch (cause) {
    throw LeaseError.from(cause);
  } finally {
    await file.close();
  }
}
