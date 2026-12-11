// Original deterministic bounded catalog discovery; all entries count before hidden-folder filtering.
import { realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { SkillDescriptor } from '@research-assistant/agent-core/skills';
import { InstructionReadError, normalComponents, type InstructionAuthorization } from '../instructions.mts';
import { Directory } from '../instructions/directory.mts';
import { SkillReadError, readFromDirectory } from './files.mts';

export interface SkillDiscovery {
  skills: SkillDescriptor[];
  rejected: [string, SkillReadError][];
}

export function discover(root: string, environment: string, maxDepth: number, authorize: InstructionAuthorization) {
  return discoverUnder(root, '', environment, maxDepth, authorize);
}

export async function discoverUnder(root: string, relative: string, environment: string, maxDepth: number, authorize: InstructionAuthorization): Promise<SkillDiscovery> {
  let directory: Directory | undefined;
  try {
    const parts = normalComponents(relative);
    if (parts.length > 16)
      throw new InstructionReadError('InvalidScope');
    let canonical: string;
    try {
      canonical = await realpath(root);
    } catch {
      throw new InstructionReadError('Unavailable');
    }
    if (!isAbsolute(root) || canonical !== root || maxDepth < 1 || maxDepth > 8 || !Number.isInteger(maxDepth) || !/[^\p{White_Space}]/u.test(environment) || Buffer.byteLength(environment) > 1024 || /\p{Cc}/u.test(environment)) {
      throw new InstructionReadError('InvalidScope');
    }
    directory = await Directory.root(root);
    const [device, inode] = await directory.identity();
    await authorize({
      canonicalPath: root,
      device,
      inode,
    });
    const result: SkillDiscovery = { skills: [], rejected: [] };
    for (const part of parts) {
      const child: Directory | null = await directory.optionalChild(part);
      if (!child)
        return result;
      await directory.close();
      directory = child;
    }
    await visit(directory, relative, environment, maxDepth, { value: 20000 }, { value: 512 }, result);
    return result;
  } catch (cause) {
    throw SkillReadError.from(cause);
  } finally {
    await directory?.close();
  }
}

async function visit(directory: Directory, relative: string, environment: string, depth: number, entries: {
  value: number;
}, directories: {
  value: number;
}, result: SkillDiscovery) {
  for (const bytes of await directory.childDirectories(entries)) {
    let name: string;
    try {
      name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new InstructionReadError('InvalidScope');
    }
    if (name.startsWith('.'))
      continue;
    if (directories.value === 0)
      throw new InstructionReadError('Budget');
    directories.value--;
    const folder = join(relative, name), source = join(folder, 'SKILL.md');
    if (Buffer.byteLength(source) > 1024) {
      throw new InstructionReadError('InvalidScope');
    }
    const child = await directory.optionalChild(name);
    if (!child)
      throw new SkillReadError('NotFound');
    try {
      let parsed;
      try {
        parsed = await readFromDirectory(child, source, environment);
      } catch (cause) {
        const error = SkillReadError.from(cause);
        if (error.kind !== 'NotFound')
          result.rejected.push([source, error]);
      }
      if (parsed) {
        if (result.skills.length === 256 || result.skills.reduce((size, skill) => size + Buffer.byteLength(skill.description), 0) + Buffer.byteLength(parsed.descriptor.description) > 1024 * 1024) {
          throw new InstructionReadError('Budget');
        }
        result.skills.push(parsed.descriptor);
      }
      if (depth > 1) {
        await visit(child, folder, environment, depth - 1, entries, directories, result);
      }
    } finally {
      await child.close();
    }
  }
}
