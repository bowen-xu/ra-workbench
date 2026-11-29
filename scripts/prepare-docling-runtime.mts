import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmod, cp, mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';

export interface PrepareDoclingRuntimeOptions {
  readonly root: string;
  readonly profile?: 'debug' | 'release';
  readonly destination?: string;
}

const executableName = process.platform === 'win32' ? 'research-docling-daemon.exe' : 'research-docling-daemon';

/** Build and publish the independent Rust Docling daemon used by Electron/Core. */
export async function prepareDoclingRuntime(options: PrepareDoclingRuntimeOptions): Promise<string> {
  const profile = options.profile ?? 'debug';
  const args = ['build', '--locked', '--manifest-path', path.join('apps/desktop/docling-daemon/Cargo.toml')];
  if (profile === 'release') args.push('--release');
  execFileSync('cargo', args, {cwd: options.root, stdio: 'inherit'});
  const artifact = path.join(options.root, 'apps/desktop/docling-daemon/target', profile, executableName);
  await stat(artifact);
  const destination = options.destination ?? path.join(options.root, '.tmp/docling-rust', executableName);
  await verifyDoclingIdentity(artifact, destination, options.root);
  await publishDoclingRuntime(artifact, destination);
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
