// Original skills/files.rs: demand-load reauthorizes and matches the complete selected version.
import { realpath } from 'node:fs/promises';
import { isAbsolute, basename, dirname, join } from 'node:path';
import { validateSkillDescriptor, acceptLoadedSkill, SkillError, type SkillDescriptor } from '@research-assistant/agent-core/skills';
import { InstructionReadError, normalComponents, type InstructionAuthorization } from '../instructions.mts';
import { Directory, readBoundedFile } from '../instructions/directory.mts';
import { parseDocument, SkillParseError, type ParsedSkill } from '../skills.mts';
import { skillOverride } from '../../system-documents/index.mts';
import { apply } from './policy.mts';

const MESSAGES = {
  Read: 'skill source unavailable or unauthorized',
  NotFound: 'skill source no longer exists',
  Parse: 'invalid skill document',
  Selection: 'skill selection is invalid or stale',
};

export class SkillReadError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES, readonly original?: unknown) {
    super(MESSAGES[kind], original === undefined ? undefined : { cause: original });
    this.name = 'SkillReadError';
  }
  static from(cause: unknown) {
    return cause instanceof SkillReadError ? cause : new SkillReadError(cause instanceof SkillParseError ? 'Parse' : cause instanceof SkillError ? 'Selection' : 'Read', cause);
  }
}

export async function openSkillDirectory(root: string, relative: string, environment: string, authorize: InstructionAuthorization) {
  let directory: Directory | undefined;
  try {
    const parts = normalComponents(relative);
    let canonical: string;
    try {
      canonical = await realpath(root);
    } catch {
      throw new InstructionReadError('Unavailable');
    }
    if (!isAbsolute(root) || canonical !== root || parts.length < 2 || parts.length > 64 || basename(relative) !== 'SKILL.md' || !/[^\p{White_Space}]/u.test(environment) || Buffer.byteLength(environment) > 1024 || /[\p{Cc}]/u.test(environment) || Buffer.byteLength(relative) > 1024) {
      throw new InstructionReadError('InvalidScope');
    }
    directory = await Directory.root(root);
    const [device, inode] = await directory.identity();
    await authorize({
      canonicalPath: root,
      device,
      inode,
    });
    for (const part of parts.slice(0, -1)) {
      const next: Directory | null = await directory.optionalChild(part);
      if (!next)
        throw new SkillReadError('NotFound');
      await directory.close();
      directory = next;
    }
    return directory;
  } catch (cause) {
    await directory?.close();
    throw SkillReadError.from(cause);
  }
}

export async function readFromDirectory(directory: Directory, relative: string, environment: string): Promise<ParsedSkill> {
  try {
    if (Buffer.byteLength(relative) > 1024) {
      throw new InstructionReadError('InvalidScope');
    }
    const defaultName = basename(dirname(relative));
    const file = await directory.configFile('SKILL.md');
    if (!file)
      throw new SkillReadError('NotFound');
    let bytes: Buffer;
    try {
      if ((await file.stat({ bigint: true })).size > 1024n * 1024n) {
        throw new InstructionReadError('Budget');
      }
      bytes = await readBoundedFile(file, 1024 * 1024 + 1);
    } finally {
      await file.close();
    }
    if (bytes.length > 1024 * 1024)
      throw new InstructionReadError('Budget');
    const parsed = parseDocument(environment, relative, defaultName, bytes);
    const metadata = await directory.optionalChild('agents');
    if (metadata) {
      try {
        const file = await metadata.configFile('openai.yaml');
        if (file) {
          try {
            apply(parsed, await readBoundedFile(file, 65537));
          } finally {
            await file.close();
          }
        }
      } finally {
        await metadata.close();
      }
    }
    return parsed;
  } catch (cause) {
    throw SkillReadError.from(cause);
  }
}

async function readDocument(root: string, relative: string, environment: string, authorize: InstructionAuthorization) {
  try {
    await using directory = await openSkillDirectory(root, relative, environment, authorize);
    const original = await readFromDirectory(directory, relative, environment);
    let text: string | null = null;
    if (environment === 'application') {
      try {
        text = await skillOverride(root, relative);
      } catch {
        throw new InstructionReadError('Unavailable');
      }
    }
    if (text !== null) {
      const parsed = parseDocument(environment, relative, basename(dirname(relative)), Buffer.from(text));
      parsed.descriptor = {
        ...parsed.descriptor,
        allow_implicit_invocation: original.descriptor.allow_implicit_invocation,
      };
      return parsed;
    }
    return original;
  } catch (cause) {
    throw SkillReadError.from(cause);
  }
}

export async function readDescriptor(root: string, relative: string, environment: string, authorize: InstructionAuthorization) {
  return (await readDocument(root, relative, environment, authorize)).descriptor;
}

export async function loadSelected(root: string, selected: SkillDescriptor, explicit: boolean, maxBytes: bigint, authorize: InstructionAuthorization) {
  try {
    validateSkillDescriptor(selected);
    if (!explicit && !selected.allow_implicit_invocation) {
      throw new SkillError('ExplicitRequired');
    }
    if (maxBytes > 1024n * 1024n)
      throw new SkillError('Budget');
    const parsed = await readDocument(root, selected.identity.source_id, selected.identity.environment_id, authorize);
    return acceptLoadedSkill(selected, parsed.loaded, explicit, maxBytes);
  } catch (cause) {
    throw SkillReadError.from(cause);
  }
}
