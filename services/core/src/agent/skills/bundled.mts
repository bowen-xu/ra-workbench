// Seed core default skills and plugin-declared bundled skills once, preserving user packages and removal receipts.
import { open, lstat, mkdir, mkdtemp, rename, rm, link, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lockDescriptor } from '../../runtime/file-lock.mts';
import { constants } from 'node:fs';
import { Directory } from '../instructions/directory.mts';
import { parseDocument } from '../skills.mts';
import { managed, SkillImportError } from './import.mts';
import { discover } from './application.mts';
import { EDIT_NOTES } from './bundled-resources.mts';
import type { Definition } from '../../system-documents/registry.mts';

interface BundledSkillPackage {
  readonly name: string;
  readonly skill: string;
  readonly references: readonly (readonly [string, string])[];
}

function collectPluginSkills(definitions: readonly Definition[]): BundledSkillPackage[] {
  const main = new Map<string, string>();
  const refs = new Map<string, [string, string][]>();
  for (const doc of definitions) {
    if (doc.skillPath === null || !doc.skillPath.startsWith('.agents/skills/')) {
      continue;
    }
    const rel = doc.skillPath.slice('.agents/skills/'.length);
    const parts = rel.split('/');
    if (parts.length === 2 && parts[1] === 'SKILL.md') {
      main.set(parts[0]!, doc.embedded);
    } else if (parts.length === 3 && parts[1] === 'references') {
      const list = refs.get(parts[0]!) ?? [];
      list.push([parts[2]!, doc.embedded]);
      refs.set(parts[0]!, list);
    }
  }
  return [...main.entries()].map(([name, skill]) => ({
    name,
    skill,
    references: refs.get(name) ?? [],
  }));
}

async function allReceiptsPresent(parent: string, receiptNames: readonly string[]): Promise<boolean> {
  try {
    const parentStat = await lstat(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink())
      return false;
    const checks = await Promise.all(receiptNames.map(async (name) => {
      try {
        const meta = await lstat(join(parent, name));
        return meta.isFile() && !meta.isSymbolicLink();
      } catch {
        return false;
      }
    }));
    return checks.every(Boolean);
  } catch {
    return false;
  }
}

export async function installDefaults(configurationDirectory: string, definitions: readonly Definition[] = []): Promise<void> {
  const pluginSkills = collectPluginSkills(definitions);
  const receiptNames = ['.bundled-edit-notes.initialized', ...pluginSkills.map(pkg => `.bundled-${pkg.name}.initialized`)];
  const parent = await managed(configurationDirectory);
  if (await allReceiptsPresent(parent, receiptNames))
    return;
  let directory: Directory;
  try {
    directory = await Directory.root(parent);
  } catch {
    throw new SkillImportError('Invalid');
  }
  try {
    const lockPath = join(parent, '.bundled-skills.lock');
    let metadata;
    try {
      metadata = await lstat(lockPath);
    } catch { }
    if (metadata && !metadata.isFile())
      throw new SkillImportError('Invalid');
    let lock;
    try {
      lock = await open(lockPath, constants.O_RDWR | constants.O_CREAT | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
      if (!(await lock.stat()).isFile())
        throw new SkillImportError('Invalid');
      await lockDescriptor(lock.fd, 'exclusive');
      await installPackage(configurationDirectory, parent, directory, 'edit-notes', '.bundled-edit-notes.initialized', EDIT_NOTES.skill, [['text-view.md', EDIT_NOTES.protocol]]);
      for (const pkg of pluginSkills) {
        await installPackage(configurationDirectory, parent, directory, pkg.name, `.bundled-${pkg.name}.initialized`, pkg.skill, pkg.references);
      }
    } catch (cause) {
      throw cause instanceof SkillImportError ? cause : new SkillImportError('Unavailable');
    } finally {
      await lock?.close();
    }
  } finally {
    await directory.close();
  }
}

async function installPackage(configurationDirectory: string, parent: string, directory: Directory, name: string, receipt: string, skill: string, references: readonly (readonly [string, string])[]) {
  let initialized;
  try {
    initialized = await directory.configFile(receipt);
  } catch {
    throw new SkillImportError('Invalid');
  }
  if (initialized) {
    await initialized.close();
    return;
  }
  let sameName: boolean;
  try {
    sameName = (await discover(configurationDirectory)).skills.some(item => item.name === name);
  } catch {
    throw new SkillImportError('Invalid');
  }
  const destination = join(parent, name);
  let metadata;
  try {
    metadata = await lstat(destination);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw new SkillImportError('Unavailable');
    }
  }
  if (metadata) {
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new SkillImportError('Invalid');
    }
  } else {
    if (sameName) {
      await recordInitialized(parent, directory, receipt);
      return;
    }
    let staging: string;
    try {
      staging = await mkdtemp(join(parent, '.bundled-'));
    } catch {
      throw new SkillImportError('Unavailable');
    }
    try {
      const package_ = join(staging, name);
      await mkdir(join(package_, 'references'), { recursive: true });
      await writeSynced(join(package_, 'SKILL.md'), skill);
      for (const [filename, text] of references) {
        await writeSynced(join(package_, 'references', filename), text);
      }
      try {
        parseDocument('application', `.agents/skills/${name}/SKILL.md`, name, Buffer.from(skill));
      } catch {
        throw new SkillImportError('Invalid');
      }
      if (process.platform !== 'win32') {
        for (const dirPath of [join(package_, 'references'), package_]) {
          await using opened = await Directory.root(dirPath);
          await opened.sync();
        }
      }
      await rename(package_, destination);
    } catch (cause) {
      throw cause instanceof SkillImportError ? cause : new SkillImportError('Unavailable');
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  await recordInitialized(parent, directory, receipt);
}

async function recordInitialized(parent: string, directory: Directory, receiptName: string) {
  const temporary = join(parent, `.bundled-receipt-${randomUUID()}.tmp`);
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    const bytes = Buffer.from('initialized-v1\n');
    let offset = 0;
    while (offset < bytes.length) {
      offset += (await file.write(bytes, offset, bytes.length - offset, null)).bytesWritten;
    }
    await file.sync();
    await link(temporary, join(parent, receiptName));
    await unlink(temporary);
    if (process.platform !== 'win32')
      await directory.sync();
  } catch {
    throw new SkillImportError('Unavailable');
  } finally {
    await file?.close();
    try {
      await unlink(temporary);
    } catch { }
  }
}

async function writeSynced(filePath: string, text: string) {
  let file;
  try {
    file = await open(filePath, 'wx');
    const bytes = Buffer.from(text);
    let offset = 0;
    while (offset < bytes.length) {
      offset += (await file.write(bytes, offset, bytes.length - offset, null)).bytesWritten;
    }
    await file.sync();
  } catch {
    throw new SkillImportError('Unavailable');
  } finally {
    await file?.close();
  }
}
