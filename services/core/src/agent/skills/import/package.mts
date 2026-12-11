// Original complete-package copies through the pinned workspace-storage owner.
import { lstat, realpath, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Directory, readBoundedFile } from '../../instructions/directory.mts';
import { normalComponents } from '../../instructions.mts';
import * as storage from '../../workspace/storage.mts';
import { SkillImportError } from '../import.mts';

export interface ByteBudget {
  value: bigint;
}

export async function checkedChild(root: string, relative: string) {
  let path: string;
  try {
    path = await realpath(root);
  } catch {
    throw new SkillImportError('Unavailable');
  }
  let directory: Directory;
  try {
    directory = await Directory.root(path);
  } catch {
    throw new SkillImportError('Invalid');
  }
  try {
    let parts: string[];
    try {
      parts = normalComponents(relative);
    } catch {
      throw new SkillImportError('Invalid');
    }
    for (const name of parts) {
      let child: Directory | null;
      try {
        child = await directory.optionalChild(name);
      } catch {
        throw new SkillImportError('Invalid');
      }
      if (!child) {
        try {
          child = await storage.createDirectory(directory, name);
        } catch {
          throw new SkillImportError('Unavailable');
        }
      }
      await directory.close();
      directory = child;
      path = join(path, name);
    }
    return path;
  } finally {
    await directory.close();
  }
}

export function copyPackage(from: string, to: string) {
  return copyPackageWithBudget(from, to, { value: 128n * 1024n * 1024n });
}

export async function copyPackageWithBudget(from: string, to: string, remaining: ByteBudget) {
  try {
    if ((await lstat(from)).isSymbolicLink())
      throw new SkillImportError('Invalid');
    const root = await realpath(from);
    let source: Directory;
    let target: Directory;
    try {
      source = await Directory.root(root);
    } catch {
      throw new SkillImportError('Invalid');
    }
    try {
      await mkdir(to);
      try {
        target = await Directory.root(await realpath(to));
      } catch {
        throw new SkillImportError('Invalid');
      }
      try {
        await visit(source, target, 0, { value: 20000 }, remaining);
      } finally {
        await target.close();
      }
    } finally {
      await source.close();
    }
  } catch (cause) {
    throw cause instanceof SkillImportError ? cause : new SkillImportError('Unavailable');
  }
}

async function visit(source: Directory, target: Directory, depth: number, count: {
  value: number;
}, remaining: ByteBudget) {
  if (depth > 16)
    throw new SkillImportError('Invalid');
  let entries;
  try {
    entries = await storage.entries(source, count);
  } catch {
    throw new SkillImportError('Invalid');
  }
  for (const [raw, kind] of entries) {
    const name = typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
    if (name === '.git')
      continue;
    if (kind === 'Directory') {
      let child: Directory;
      try {
        child = await source.child(name);
      } catch {
        throw new SkillImportError('Invalid');
      }
      try {
        let output: Directory;
        try {
          output = await storage.createDirectory(target, name);
        } catch {
          throw new SkillImportError('Unavailable');
        }
        try {
          await visit(child, output, depth + 1, count, remaining);
        } finally {
          await output.close();
        }
      } finally {
        await child.close();
      }
    } else if (kind === 'File') {
      let file;
      try {
        file = await source.configFile(name);
      } catch {
        throw new SkillImportError('Invalid');
      }
      if (!file)
        throw new SkillImportError('Conflict');
      let metadata;
      let bytes: Buffer;
      try {
        metadata = await file.stat({ bigint: true });
        if (metadata.size > remaining.value)
          throw new SkillImportError('Invalid');
        bytes = await readBoundedFile(file, Number(remaining.value + 1n));
      } finally {
        await file.close();
      }
      if (BigInt(bytes.length) > remaining.value)
        throw new SkillImportError('Invalid');
      if (BigInt(bytes.length) !== metadata.size)
        throw new SkillImportError('Conflict');
      remaining.value -= BigInt(bytes.length);
      let output;
      try {
        output = await storage.createFile(target, name, bytes, false);
        await output.chmod(Number(metadata.mode));
      } catch {
        throw new SkillImportError('Unavailable');
      } finally {
        await output?.close();
      }
    } else {
      throw new SkillImportError('Invalid');
    }
  }
}
