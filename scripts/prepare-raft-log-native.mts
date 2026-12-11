import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export interface PrepareRaftLogNativeOptions {
  readonly root: string;
  readonly profile?: 'debug' | 'release';
  readonly destination?: string;
}

export function raftLogLibraryFilename(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'libresearch_raft_log.dylib';
  if (platform === 'win32') return 'research_raft_log.dll';
  return 'libresearch_raft_log.so';
}

async function sourceFiles(directory: string, prefix = ''): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if (entry.name === 'target' || entry.name === 'node_modules' || entry.name === '.git') continue;
    const relative = prefix + entry.name;
    const location = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await sourceFiles(location, relative + '/'));
    else if (entry.isFile()) result.push(relative);
  }
  return result.sort();
}

async function nativeSourceFingerprint(root: string): Promise<string> {
  const base = path.join(root, 'packages/data-runtime/native');
  const files = await sourceFiles(base);
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file);
    hash.update('\0');
    hash.update(await readFile(path.join(base, file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function cachedFingerprint(file: string): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as {fingerprint?: unknown};
    return typeof parsed.fingerprint === 'string' ? parsed.fingerprint : undefined;
  } catch {
    return undefined;
  }
}

async function writeFingerprint(file: string, fingerprint: string): Promise<void> {
  const temporary = `${file}.tmp-${process.pid}`;
  try {
    await writeFile(temporary, JSON.stringify({version: 1, fingerprint}) + '\n', {flag: 'w'});
    await rename(temporary, file);
  } finally {
    await rm(temporary, {force: true});
  }
}

async function publishLibrary(source: string, destination: string): Promise<void> {
  await mkdir(path.dirname(destination), {recursive: true});
  try {
    if ((await readFile(source)).equals(await readFile(destination))) return;
  } catch (cause) {
    if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) throw cause;
  }
  const temporary = `${destination}.tmp-${process.pid}`;
  try {
    await writeFile(temporary, await readFile(source));
    await rename(temporary, destination);
  } finally {
    await rm(temporary, {force: true});
  }
}

/** Build and publish the native Rust raft-engine cdylib into data-runtime/lib/native. */
export async function prepareRaftLogNative(options: PrepareRaftLogNativeOptions): Promise<string> {
  const profile = options.profile ?? 'release';
  const libraryName = raftLogLibraryFilename();
  const destination = options.destination
    ?? path.join(options.root, 'packages/data-runtime/lib/native', libraryName);
  const artifact = path.join(options.root, 'packages/data-runtime/native/target', profile, libraryName);
  const sourceCache = path.join(options.root, 'packages/data-runtime/native/target', `${profile}.source.json`);
  const fingerprint = await nativeSourceFingerprint(options.root);
  let reusable = (await cachedFingerprint(sourceCache)) === fingerprint;
  try {await stat(artifact);} catch {reusable = false;}
  if (!reusable) {
    const args = ['build', '--locked', '--offline', '--manifest-path', 'packages/data-runtime/native/Cargo.toml'];
    if (profile === 'release') args.push('--release');
    execFileSync('cargo', args, {cwd: options.root, stdio: 'inherit'});
  }
  await stat(artifact);
  await publishLibrary(artifact, destination);
  await mkdir(path.dirname(sourceCache), {recursive: true});
  await writeFingerprint(sourceCache, fingerprint);
  return destination;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const profile = process.argv.includes('--debug') ? 'debug' : 'release';
  const destination = await prepareRaftLogNative({root, profile});
  console.log(`Native raft-engine library ready at ${destination}`);
}
