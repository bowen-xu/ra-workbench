// Seed core default skills and plugin-declared bundled skills, upgrading unmodified seeded packages on plugin updates while preserving user packages, edits, and removal receipts.
import { open, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { lockDescriptor } from '../../runtime/file-lock.mts';
import { constants } from 'node:fs';
import { Directory, readBoundedFile } from '../instructions/directory.mts';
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

function computePackageHash(skill: string, references: readonly (readonly [string, string])[]): string {
  const hash = createHash('sha256');
  hash.update('skill\0');
  hash.update(skill);
  hash.update('\0');
  const sorted = [...references].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [filename, content] of sorted) {
    hash.update('ref:');
    hash.update(filename);
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function computeDiskPackageHash(destination: string): Promise<string | null> {
  try {
    const skillText = await readFile(join(destination, 'SKILL.md'), 'utf8');
    const refDir = join(destination, 'references');
    const refs: [string, string][] = [];
    try {
      const entries = await readdir(refDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile()) {
          refs.push([entry.name, await readFile(join(refDir, entry.name), 'utf8')]);
        }
      }
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        return null;
      }
    }
    return computePackageHash(skillText, refs);
  } catch {
    return null;
  }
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

async function allReceiptsUpToDate(
  parent: string,
  expectedReceipts: readonly (readonly [string, string])[],
): Promise<boolean> {
  try {
    const parentStat = await lstat(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink())
      return false;
    const checks = await Promise.all(expectedReceipts.map(async ([name, expectedHash]) => {
      try {
        const receiptPath = join(parent, name);
        const meta = await lstat(receiptPath);
        if (!meta.isFile() || meta.isSymbolicLink())
          return false;
        const raw = (await readFile(receiptPath, 'utf8')).trim();
        return raw === `initialized-v2:${expectedHash}` || raw === 'user-owned';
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
  const allPackages: readonly (readonly [string, string, string, readonly (readonly [string, string])[]])[] = [
    ['edit-notes', '.bundled-edit-notes.initialized', EDIT_NOTES.skill, [['text-view.md', EDIT_NOTES.protocol]]],
    ...pluginSkills.map(pkg => [pkg.name, `.bundled-${pkg.name}.initialized`, pkg.skill, pkg.references] as const),
  ];
  const expectedReceipts = allPackages.map(([, receipt, skill, refs]) => [receipt, computePackageHash(skill, refs)] as const);
  const parent = await managed(configurationDirectory);
  if (await allReceiptsUpToDate(parent, expectedReceipts))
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
      for (const [name, receipt, skill, refs] of allPackages) {
        await installPackage(configurationDirectory, parent, directory, name, receipt, skill, refs);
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

async function stageAndSwapPackage(
  parent: string,
  destination: string,
  name: string,
  skill: string,
  references: readonly (readonly [string, string])[],
  replaceExisting: boolean,
): Promise<void> {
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
    if (replaceExisting) {
      const backup = join(staging, `${name}.prev`);
      await rename(destination, backup);
      try {
        await rename(package_, destination);
      } catch (swapErr) {
        try {
          await rename(backup, destination);
        } catch { }
        throw swapErr;
      }
    } else {
      await rename(package_, destination);
    }
  } catch (cause) {
    throw cause instanceof SkillImportError ? cause : new SkillImportError('Unavailable');
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function installPackage(configurationDirectory: string, parent: string, directory: Directory, name: string, receipt: string, skill: string, references: readonly (readonly [string, string])[]) {
  const expectedHash = computePackageHash(skill, references);
  const expectedToken = `initialized-v2:${expectedHash}`;

  let existingReceipt: string | null = null;
  let initialized;
  try {
    initialized = await directory.configFile(receipt);
  } catch {
    throw new SkillImportError('Invalid');
  }
  if (initialized) {
    try {
      existingReceipt = (await readBoundedFile(initialized, 4096)).toString('utf8').trim();
    } finally {
      await initialized.close();
    }
  }

  if (existingReceipt === expectedToken || existingReceipt === 'user-owned') {
    return;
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

  if (existingReceipt !== null) {
    // Receipt already existed from an earlier install: preserve user removals and user disk edits.
    if (!metadata) {
      await recordReceipt(parent, directory, receipt, 'user-owned');
      return;
    }
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new SkillImportError('Invalid');
    }
    if (existingReceipt.startsWith('initialized-v2:')) {
      const prevHash = existingReceipt.slice('initialized-v2:'.length);
      const diskHash = await computeDiskPackageHash(destination);
      if (diskHash !== prevHash) {
        await recordReceipt(parent, directory, receipt, 'user-owned');
        return;
      }
    }
    await stageAndSwapPackage(parent, destination, name, skill, references, true);
    await recordReceipt(parent, directory, receipt, expectedToken);
    return;
  }

  let sameName: boolean;
  try {
    sameName = (await discover(configurationDirectory)).skills.some(item => item.name === name);
  } catch {
    throw new SkillImportError('Invalid');
  }
  if (metadata) {
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new SkillImportError('Invalid');
    }
    await recordReceipt(parent, directory, receipt, 'user-owned');
    return;
  }
  if (sameName) {
    await recordReceipt(parent, directory, receipt, 'user-owned');
    return;
  }
  await stageAndSwapPackage(parent, destination, name, skill, references, false);
  await recordReceipt(parent, directory, receipt, expectedToken);
}

async function recordReceipt(parent: string, directory: Directory, receiptName: string, token: string) {
  const temporary = join(parent, `.bundled-receipt-${randomUUID()}.tmp`);
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    const bytes = Buffer.from(`${token}\n`);
    let offset = 0;
    while (offset < bytes.length) {
      offset += (await file.write(bytes, offset, bytes.length - offset, null)).bytesWritten;
    }
    await file.sync();
    await rename(temporary, join(parent, receiptName));
    if (process.platform !== 'win32')
      await directory.sync();
  } catch {
    throw new SkillImportError('Unavailable');
  } finally {
    await file?.close();
    try {
      await rm(temporary, { force: true });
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
