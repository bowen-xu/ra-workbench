import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmod, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';

export interface PrepareDoclingRuntimeOptions {
  readonly root: string;
  readonly profile?: 'debug' | 'release';
  readonly destination?: string;
}

const executableName = process.platform === 'win32' ? 'research-docling-daemon.exe' : 'research-docling-daemon';

async function sourceFiles(directory: string, prefix = ''): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if (entry.name === 'target' || entry.name === 'node_modules' || entry.name === '.git') continue;
    const relative = prefix + entry.name, location = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await sourceFiles(location, relative + '/'));
    else if (entry.isFile()) result.push(relative);
  }
  return result.sort();
}

/** Fingerprint only the daemon's inputs, so repeated dev generations do not
 * invoke Cargo when the already-built approved daemon is unchanged. */
async function daemonSourceFingerprint(root: string): Promise<string> {
  const directories = ['apps/desktop/docling-daemon', 'packages/docling-runtime'];
  const files: string[] = [];
  for (const directory of directories) {
    const relative = await sourceFiles(path.join(root, directory));
    files.push(...relative.map(file => directory + '/' + file));
  }
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    hash.update(file); hash.update('\0'); hash.update(await readFile(path.join(root, file))); hash.update('\0');
  }
  return hash.digest('hex');
}

async function cachedSourceFingerprint(file: string): Promise<string | undefined> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8')) as {fingerprint?: unknown};
    return typeof value.fingerprint === 'string' ? value.fingerprint : undefined;
  } catch { return undefined; }
}

async function writeSourceFingerprint(file: string, fingerprint: string): Promise<void> {
  const temporary = `${file}.tmp-${process.pid}`;
  try { await writeFile(temporary, JSON.stringify({version: 1, fingerprint}) + '\n', {flag: 'w'}); await rename(temporary, file); }
  finally { await rm(temporary, {force: true}); }
}

/** Build and publish the independent Rust Docling daemon used by Electron/Core. */
export async function prepareDoclingRuntime(options: PrepareDoclingRuntimeOptions): Promise<string> {
  const profile = options.profile ?? 'debug';
  const destination = options.destination ?? path.join(options.root, '.tmp/docling-rust', executableName);
  const artifact = path.join(options.root, 'apps/desktop/docling-daemon/target', profile, executableName);
  const sourceCache = `${destination}.source.json`, fingerprint = await daemonSourceFingerprint(options.root);
  const args = ['build', '--locked', '--manifest-path', path.join('apps/desktop/docling-daemon/Cargo.toml')];
  if (profile === 'release') args.push('--release');
  let reusable = (await cachedSourceFingerprint(sourceCache)) === fingerprint;
  try { await stat(artifact); } catch { reusable = false; }
  if (!reusable) execFileSync('cargo', args, {cwd: options.root, stdio: 'inherit'});
  await stat(artifact);
  await mkdir(path.dirname(destination), {recursive: true});
  await verifyDoclingIdentity(artifact, destination, options.root);
  await publishDoclingRuntime(artifact, destination);
  await writeSourceFingerprint(sourceCache, fingerprint);
  return destination;
}

async function verifyDoclingIdentity(artifact: string, destination: string, root: string): Promise<void> {
  const digest = createHash('sha256').update(await readFile(artifact)).digest('hex'), cache = `${destination}.identity.json`;
  let version: string | undefined;
  try {
    const value = JSON.parse(await readFile(cache, 'utf8')) as {sha256?: unknown; version?: unknown};
    if (value.sha256 === digest && typeof value.version === 'string') version = value.version;
  } catch {}
  if (version === undefined) {
    version = execFileSync(artifact, ['--version'], {cwd: root, encoding: 'utf8', timeout: 10_000});
    if (!/^research-docling-daemon 2\.45\.7 fp32 protocol=2 parser=\d+ service=\d+\s*$/u.test(version)) {
      throw new Error(`DOCLING_RUST_IDENTITY_INVALID: ${version.trim()}`);
    }
    const temporary = `${cache}.tmp-${process.pid}`;
    try {await writeFile(temporary, JSON.stringify({sha256: digest, version}) + '\n', {flag: 'w'}); await rename(temporary, cache);}
    finally {await rm(temporary, {force: true});}
  }
  if (!/^research-docling-daemon 2\.45\.7 fp32 protocol=2 parser=\d+ service=\d+\s*$/u.test(version)) {
    throw new Error(`DOCLING_RUST_IDENTITY_INVALID: ${version.trim()}`);
  }
}

export async function publishDoclingRuntime(source: string, destination: string): Promise<void> {
  const directory = path.dirname(destination);
  await mkdir(directory, {recursive: true});
  try {
    if ((await readFile(source)).equals(await readFile(destination))) return;
  } catch (cause) {
    if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) throw cause;
  }
  const temporary = path.join(directory, `.preparing-${process.pid}-${Date.now()}`);
  try {
    await cp(source, temporary);
    if (process.platform !== 'win32') await chmod(temporary, 0o755);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, {force: true});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const root = path.resolve(new URL('../', import.meta.url).pathname);
  const profile = process.argv.includes('--release') ? 'release' : 'debug';
  await prepareDoclingRuntime({root, profile});
}
