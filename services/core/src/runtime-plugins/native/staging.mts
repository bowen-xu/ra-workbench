// Original core/runtime_plugins/native/staging.rs, Workbench c54f796.
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir, mkdtemp, chmod, lstat, realpath, open, unlink, rmdir, rm, type FileHandle} from 'node:fs/promises';
import {bufferDirectory} from '../../runtime/buffer-directory.mts';
import {lockDescriptor} from '../../runtime/file-lock.mts';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {RuntimePluginCatalog} from '../index.mts';
import {BACKEND_DIRECTORY_PREFIX, backendDirectoryMayBeInUse} from './staging-backend.mts';
const NAMESPACE = 'research-assistant-native-v1', OWNER = 'owner.lock', REGISTRY = 'registry.lock', ENTRY_LIMIT = 4096;
function invalid(): Error {return Object.assign(new Error('native staging ownership changed'), {code: 'EINVAL', ioKind: 'InvalidData'});}
function locked(file: FileHandle, operation: 'ex' | 'exnb' | 'un'): Promise<void> {return lockDescriptor(file.fd, operation === 'un' ? 'unlock' : 'exclusive', operation === 'exnb');}
function code(error: unknown): unknown {return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;}
interface Entry {readonly name: Buffer; readonly filename: string | null; readonly absolute: Buffer; readonly isDirectory: boolean}
async function entries(directory: string): Promise<Entry[]> {
  const found: Entry[] = [];
  for await (const entry of bufferDirectory(directory)) {
    if (found.length === ENTRY_LIMIT) throw new Error('native staging entry limit');
    let filename: string | null; try {filename = new TextDecoder('utf-8', {fatal: true}).decode(entry.name);} catch {filename = null;}
    found.push({name: entry.name, filename, absolute: Buffer.concat([Buffer.from(directory + path.sep), entry.name]), isDirectory: entry.isDirectory()});
  }
  return found;
}
async function privateDirectory(directory: string): Promise<void> {
  const metadata = await lstat(directory, {bigint: true}), uid = process.geteuid?.();
  if (!metadata.isDirectory() || uid === undefined || metadata.uid !== BigInt(uid) || (metadata.mode & 0o7777n) !== 0o700n || await realpath(directory) !== directory) throw invalid();
}
async function validateLock(file: FileHandle): Promise<FileHandle> {
  try {const metadata = await file.stat({bigint: true}), uid = process.geteuid?.();
    if (!metadata.isFile() || uid === undefined || metadata.uid !== BigInt(uid) || (metadata.mode & 0o7777n) !== 0o600n || metadata.nlink !== 1n) throw invalid(); return file;
  } catch (cause) {await file.close(); throw cause;}
}
function privateLock(filename: string): Promise<FileHandle> {return open(filename, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600).then(validateLock);}
function existingLock(filename: string): Promise<FileHandle> {return open(filename, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK).then(validateLock);}
export async function validateContents(directory: string): Promise<void> {
  const device = (await lstat(directory, {bigint: true})).dev; let count = 0;
  for (const entry of await entries(directory)) {
    if (entry.filename === OWNER) continue;
    if (entry.filename === null || !entry.filename.startsWith('research-native-host-') && !entry.filename.startsWith('research-native-input-') && !entry.filename.startsWith(BACKEND_DIRECTORY_PREFIX)) throw invalid();
    if (!entry.isDirectory) continue;
    const child = path.join(directory, entry.filename); await privateDirectory(child);
    if ((await lstat(child, {bigint: true})).dev !== device) throw invalid();
    for (const file of await entries(child)) {count++; if (count > ENTRY_LIMIT || file.isDirectory) throw invalid();}
  }
}
export async function removeAbandoned(directory: string): Promise<void> {
  for (const entry of await entries(directory)) {if (entry.filename === OWNER) continue; if (entry.isDirectory) await rm(entry.absolute, {recursive: true}); else await unlink(entry.absolute);}
  try {await unlink(path.join(directory, OWNER));} catch (cause) {if (code(cause) !== 'ENOENT') throw cause;}
  await rmdir(directory);
}
async function collectAbandonedSession(directory: string): Promise<void> {
  for (const child of await entries(directory)) {
    if (child.isDirectory && child.filename?.startsWith(BACKEND_DIRECTORY_PREFIX)
      && await backendDirectoryMayBeInUse(path.join(directory, child.filename))) {return;}
  }
  await validateContents(directory);
  await removeAbandoned(directory);
}
async function collectAbandoned(root: string): Promise<void> {
  for (const entry of await entries(root)) {
    if (entry.filename === null || !entry.filename.startsWith('session-') || !entry.isDirectory) continue;
    const id = entry.filename.slice('session-'.length); let canonical: unknown;
    try {canonical = readShape({kind: 'uuid'}, id);} catch {continue;} if (canonical !== id) continue;
    const directory = path.join(root, entry.filename); await privateDirectory(directory); let lock: FileHandle;
    try {lock = await existingLock(path.join(directory, OWNER));}
    catch (cause) {if (code(cause) === 'ENOENT') {await collectAbandonedSession(directory); continue;} throw cause;}
    try {
      try {await locked(lock, 'exnb');} catch (cause) {if (code(cause) === 'EWOULDBLOCK' || code(cause) === 'EAGAIN') continue; throw cause;}
      await collectAbandonedSession(directory);
    } finally {await lock.close();}
  }
}
export class StagingSession implements AsyncDisposable {
  private closed = false;
  private constructor(private readonly directory: string, private readonly root: string, private readonly ownerLock: FileHandle, private readonly references = {value: 1}) {}
  retain(): StagingSession {if (this.closed) throw invalid(); this.references.value++; return new StagingSession(this.directory, this.root, this.ownerLock, this.references);}
  static async openIn(parent: string): Promise<StagingSession> {
    const root = path.join(parent, NAMESPACE); try {await mkdir(root, {mode: 0o700});} catch (cause) {if (code(cause) !== 'EEXIST') throw cause;}
    await privateDirectory(root); const registry = await privateLock(path.join(root, REGISTRY));
    try {
      await locked(registry, 'ex'); await collectAbandoned(root); const directory = path.join(root, `session-${randomUUID()}`);
      await mkdir(directory, {mode: 0o700}); const lock = await privateLock(path.join(directory, OWNER));
      try {await locked(lock, 'exnb'); return new StagingSession(directory, root, lock);} catch (cause) {await lock.close(); throw cause;}
    } finally {await registry.close();}
  }
  path(): string {return this.directory;}
  async validate(): Promise<void> {
    await privateDirectory(this.root); await privateDirectory(this.directory);
    const actual = await lstat(path.join(this.directory, OWNER), {bigint: true}), expected = await this.ownerLock.stat({bigint: true});
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw invalid();
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (this.closed) return; this.closed = true;
    if (--this.references.value !== 0) return;
    try {
      await this.validate(); const registry = await privateLock(path.join(this.root, REGISTRY));
      try {await locked(registry, 'exnb'); const found = await entries(this.directory); if (found.length === 1 && found[0]?.filename === OWNER) {await unlink(path.join(this.directory, OWNER)); await rmdir(this.directory);}}
      finally {await registry.close();}
    } catch (cause) {console.error('Native staging owner cleanup deferred:', code(cause));}
    try {await locked(this.ownerLock, 'un');} catch (cause) {console.error('Native staging ownership unlock failed:', code(cause));}
    await this.ownerLock.close();
  }
}
/** Catalog owns this session until its drained services and retained temporary owners close. */
export function forCatalog(catalog: RuntimePluginCatalog): Promise<StagingSession> {
  return catalog.nativeStaging.run(async slot => {if (slot.session !== null) {await slot.session.validate(); return slot.session.retain();}
    const created = await StagingSession.openIn(await realpath(os.tmpdir())); slot.session = created; return created.retain();});
}
export class TemporaryDirectory implements AsyncDisposable {
  private retained = false;
  private constructor(private readonly directory: string) {}
  static async create(parent: string, prefix: string): Promise<TemporaryDirectory> {return new TemporaryDirectory(await mkdtemp(path.join(parent, prefix)));}
  path(): string {return this.directory;}
  keep(): string {this.retained = true; return this.directory;}
  async [Symbol.asyncDispose](): Promise<void> {if (!this.retained) await rm(this.directory, {recursive: true, force: true});}
}
