import {execFileSync} from 'node:child_process';
import {chmod, cp, mkdir, readFile, rename, rm, stat} from 'node:fs/promises';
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
  const version = execFileSync(artifact, ['--version'], {cwd: options.root, encoding: 'utf8', timeout: 10_000});
  if (!/^research-docling-daemon 2\.45\.7 fp32 protocol=2 parser=\d+ service=\d+\s*$/u.test(version)) {
    throw new Error(`DOCLING_RUST_IDENTITY_INVALID: ${version.trim()}`);
  }
  const destination = options.destination ?? path.join(options.root, '.tmp/docling-rust', executableName);
  await publishDoclingRuntime(artifact, destination);
  return destination;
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
