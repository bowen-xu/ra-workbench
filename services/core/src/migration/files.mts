import {createReadStream} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {copyFile, lstat, mkdir, open, readFile, realpath, rename, rm} from 'node:fs/promises';
import path from 'node:path';
import {MigrationError} from './contracts.mts';
import type {MigrationFile} from './contracts.mts';

export async function hashFile(filename: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(filename)) hash.update(bytes);
  return hash.digest('hex');
}

export async function atomicJson(filename: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filename), {recursive: true, mode: 0o700});
  const temporary = filename + '.' + randomUUID() + '.pending';
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value, null, 2) + '\n');
    await file.sync();
  } finally {await file.close();}
  try {
    await rename(temporary, filename);
    await syncDirectory(path.dirname(filename));
  } finally {await rm(temporary, {force: true});}
}

export async function readJson(filename: string): Promise<unknown | undefined> {
  try {return JSON.parse(await readFile(filename, 'utf8')) as unknown;} catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') return undefined;
    throw cause;
  }
}

export function relativeFile(value: string): boolean {
  return value.length > 0 && !value.includes('\0') && !value.includes('\\') && !path.isAbsolute(value)
    && value.split('/').every(component => component !== '' && component !== '.' && component !== '..');
}

export async function verifyFile(root: string, expected: MigrationFile): Promise<string> {
  if (!relativeFile(expected.path)) throw new MigrationError('data_migration_unsafe_path');
  const filename = path.join(root, expected.path);
  const metadata = await lstat(filename);
  const resolvedRoot = await realpath(root);
  const resolved = await realpath(filename);
  if (!metadata.isFile() || !resolved.startsWith(resolvedRoot + path.sep)
    || metadata.size.toString() !== expected.bytes || await hashFile(filename) !== expected.sha256) {
    throw new MigrationError('data_migration_artifact_mismatch');
  }
  return filename;
}

export async function copyVerifiedFile(source: string, target: string, expected: MigrationFile): Promise<void> {
  const filename = await verifyFile(source, expected);
  const destination = path.join(target, expected.path);
  await mkdir(path.dirname(destination), {recursive: true, mode: 0o700});
  const resolvedTarget = await realpath(target);
  const resolvedParent = await realpath(path.dirname(destination));
  if (resolvedParent !== resolvedTarget && !resolvedParent.startsWith(resolvedTarget + path.sep)) {
    throw new MigrationError('data_migration_unsafe_path');
  }
  const temporary = destination + '.' + randomUUID() + '.pending';
  await copyFile(filename, temporary);
  const file = await open(temporary, 'r+');
  try {await file.chmod(0o600); await file.sync();} finally {await file.close();}
  try {
    if (await hashFile(temporary) !== expected.sha256) throw new MigrationError('data_migration_copy_mismatch');
    await rename(temporary, destination);
    await syncDirectory(path.dirname(destination));
  } finally {await rm(temporary, {force: true});}
}

export async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, 'r');
  try {await handle.sync();} finally {await handle.close();}
}
