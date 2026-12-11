// Adapted from OpenAI Codex e363b08c, Copyright 2025 OpenAI, Apache-2.0; original Workbench instructions.rs.
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { candidateFilenames, type InstructionDocument } from '@research-assistant/agent-core/instructions';
import { Directory, readBoundedFile } from './instructions/directory.mts';

export { Directory };
export const MAX_READ_BYTES = 8 * 1024 * 1024;
const MESSAGES = {
  InvalidScope: 'invalid instruction scope',
  Unauthorized: 'instruction root is not authorized',
  Unavailable: 'instruction source unavailable',
  Budget: 'instruction source exceeds read limit',
  UnsupportedPlatform: 'secure instruction reads are unavailable on this platform',
  Encoding: 'instruction source is not UTF-8',
};

export class InstructionReadError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
    this.name = 'InstructionReadError';
  }
}

export interface InstructionRootIdentity {
  readonly canonicalPath: string;
  readonly device: bigint;
  readonly inode: bigint;
}
export type InstructionAuthorization = (identity: InstructionRootIdentity) => void | Promise<void>;

export function normalComponents(value: string) {
  if (isAbsolute(value) || value === '.' || value.startsWith('./')) {
    throw new InstructionReadError('InvalidScope');
  }
  const parts = value.split('/').filter(part => part !== '' && part !== '.');
  if (parts.some(part => part === '..'))
    throw new InstructionReadError('InvalidScope');
  return parts;
}

export function readProjectInstructions(root: string, cwd: string, environmentId: string, fallbacks: readonly string[], authorize: InstructionAuthorization) {
  return readProjectInstructionScopes(root, [cwd], environmentId, fallbacks, authorize);
}

export function readProjectInstructionScopes(root: string, scopes: readonly string[], environmentId: string, fallbacks: readonly string[], authorize: InstructionAuthorization) {
  return readProjectInstructionScopesWithFallbacks(root, scopes, environmentId, () => fallbacks, authorize);
}

export async function readProjectInstructionScopesWithFallbacks(root: string, scopes: readonly string[], environmentId: string, fallbacks: (scope: string) => readonly string[] | Promise<readonly string[]>, authorize: InstructionAuthorization): Promise<InstructionDocument[]> {
  let canonical: string;
  try {
    canonical = await realpath(root);
  } catch {
    throw new InstructionReadError('Unavailable');
  }
  if (!/[^\p{White_Space}]/u.test(environmentId) || !isAbsolute(root) || canonical !== root || scopes.length === 0 || scopes.length > 256) {
    throw new InstructionReadError('InvalidScope');
  }
  const components = scopes.map(scope => {
    const parts = normalComponents(scope);
    if (parts.length > 64)
      throw new InstructionReadError('InvalidScope');
    return parts;
  });
  const rootHandle = await Directory.root(root);
  const directories: {
    path: string;
    handle: Directory;
  }[] = [{ path: root, handle: rootHandle }];
  const indices = new Map([[root, 0]]);
  try {
    const [device, inode] = await rootHandle.identity();
    await authorize({
      canonicalPath: root,
      device,
      inode,
    });
    for (const cwd of components) {
      let parentIndex = 0;
      for (const component of cwd) {
        const parent = directories[parentIndex]!;
        const path = join(parent.path, component);
        const existing = indices.get(path);
        if (existing !== undefined) {
          parentIndex = existing;
          continue;
        }
        if (directories.length >= 256)
          throw new InstructionReadError('Budget');
        const child = await parent.handle.child(component);
        parentIndex = directories.length;
        indices.set(path, parentIndex);
        directories.push({ path, handle: child });
      }
    }
    const documents: InstructionDocument[] = [];
    let remaining = MAX_READ_BYTES;
    for (const directory of directories) {
      const scope = relative(root, directory.path);
      let names: string[];
      try {
        names = candidateFilenames(await fallbacks(scope));
      } catch (cause) {
        if (cause instanceof InstructionReadError)
          throw cause;
        throw new InstructionReadError('InvalidScope');
      }
      for (const name of names) {
        const file = await directory.handle.file(name);
        if (!file)
          continue;
        try {
          let bytes: Buffer;
          try {
            if ((await file.stat({ bigint: true })).size > BigInt(remaining)) {
              throw new InstructionReadError('Budget');
            }
            bytes = await readBoundedFile(file, remaining + 1);
          } catch (cause) {
            if (cause instanceof InstructionReadError)
              throw cause;
            throw new InstructionReadError('Unavailable');
          }
          if (bytes.length > remaining)
            throw new InstructionReadError('Budget');
          remaining -= bytes.length;
          let text: string;
          try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
          } catch {
            throw new InstructionReadError('Encoding');
          }
          documents.push({
            environment_id: environmentId,
            scope_id: scope === '' ? '.' : scope,
            source_id: relative(root, join(directory.path, name)),
            revision: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
            text,
          });
          break;
        } finally {
          await file.close();
        }
      }
    }
    return documents;
  } finally {
    for (const directory of directories.reverse())
      await directory.handle.close();
  }
}

export async function inspectInstructionRoot<T>(root: string, inspect: (identity: InstructionRootIdentity) => T | Promise<T>) {
  let canonical: string;
  try {
    canonical = await realpath(root);
  } catch {
    throw new InstructionReadError('Unavailable');
  }
  if (!isAbsolute(root) || canonical !== root) {
    throw new InstructionReadError('InvalidScope');
  }
  await using directory = await Directory.root(root);
  const [device, inode] = await directory.identity();
  return inspect({
    canonicalPath: root,
    device,
    inode,
  });
}
