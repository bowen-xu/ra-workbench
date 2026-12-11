import {access, mkdir, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = path.join(root, '.tmp/stages-3');
await mkdir(evidence, {recursive: true});
const bin = path.join(evidence, `no-rust-bin-${process.pid}`);
const originalPath = (process.env.PATH ?? '').split(path.delimiter);
async function executable(name: string): Promise<string> {
  for (const directory of originalPath) {
    const candidate = path.join(directory, name);
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate;
  }
  throw new Error(`NO_RUST_VERIFY_TOOL_MISSING: ${name}`);
}
const ignoredDirectories = new Set(['.git', '.cache', '.tmp', 'node_modules', 'lib', 'dist', '.generated', 'target']);
const approvedRustPrefixes = ['apps/desktop/docling-daemon/', 'packages/docling-runtime/', 'packages/data-runtime/native/', 'services/core/native/icu-collator-wasm/'];
async function ownedRustArtifacts(): Promise<string[]> {
  const roots = ['apps', 'packages', 'services', 'scripts'];
  const found: string[] = [];
  async function walk(relative: string): Promise<void> {
    const directory = path.join(root, relative);
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name)) await walk(child);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith('.rs') || entry.name === 'Cargo.toml' || entry.name === 'Cargo.lock'
        || entry.name === 'build.rs' || entry.name.startsWith('tauri.conf.')) found.push(child);
    }
  }
  for (const directory of roots) await walk(directory);
  return found.sort();
}
const allRustArtifacts = await ownedRustArtifacts();
const approvedRustArtifacts = allRustArtifacts.filter(value => approvedRustPrefixes.some(prefix => value.startsWith(prefix)));
const rustArtifacts = allRustArtifacts.filter(value => !approvedRustArtifacts.includes(value));
if (rustArtifacts.length > 0) throw new Error(`NO_RUST_OWNED_ARTIFACTS_DETECTED: ${rustArtifacts.join(',')}`);
await mkdir(bin, {recursive: true});
try {
  await symlink(process.execPath, path.join(bin, 'node'));
  for (const name of ['npm', 'pnpm']) await symlink(await executable(name), path.join(bin, name));
  const environment = {...process.env, PATH: bin, RESEARCH_ASSISTANT_SKIP_NATIVE_RAFT_BUILD: '1'};
  for (const name of ['cargo', 'rustc', 'wasm-bindgen']) {
    const probe = execFileSync('node', ['-e', `process.exit(require('node:child_process').spawnSync(${JSON.stringify(name)}, ['--version']).error?.code === 'ENOENT' ? 0 : 1)`], {cwd: root, env: environment});
    void probe;
  }
  const commands: readonly (readonly [string, readonly string[]])[] = [
    ['core-types', ['scripts/build-core-runtime.mts', '--incremental']],
    ['core-tests-types', ['node_modules/typescript/bin/tsc', '-p', 'services/core/tsconfig.all-tests.json', '--pretty', 'false']],
    ['desktop-renderer', ['scripts/build-desktop-renderer.mts']],
    ['desktop-contracts', ['node_modules/typescript/bin/tsc', '-p', 'apps/desktop/tsconfig.json', '--noEmit', '--pretty', 'false']],
    ['development-contracts', ['node_modules/typescript/bin/tsc', '-p', 'scripts/tsconfig.electron-development.json', '--pretty', 'false']],
    ['workbench-boundaries', ['scripts/check-workbench-boundaries.mts']],
  ];
  const completed: string[] = [];
  for (const [name, args] of commands) {
    execFileSync(process.execPath, args, {cwd: root, env: environment, stdio: 'inherit'});
    completed.push(name);
  }
  const result = {status: 'passed', platform: process.platform, arch: process.arch,
    node: process.version, unavailable: ['cargo', 'rustc', 'wasm-bindgen'], approvedRustException: 'Docling Rust daemon, Raft Engine native log, and ICU4X WASM collator',
    approvedRustArtifacts, ownedRustArtifacts: rustArtifacts, completed};
  await writeFile(path.join(evidence, 'workbench-no-rust-result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally {
  await rm(bin, {recursive: true, force: true});
}
