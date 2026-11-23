import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp, mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Explicit historical fixture preparation. Ordinary Core and contract entry points
// consume the resulting pinned tool descriptor and do not invoke a Rust toolchain.
const root = fileURLToPath(new URL('../../', import.meta.url));
const original = path.join(root, '.tmp/stages-3/original/ra-workbench');
const archive = path.resolve(root, '../.archive/pre-typescript-2026-11-17/legacy-workspace/ra-workbench');
const output = path.join(root, '.tmp/stages-3/legacy-tool');
await mkdir(output, {recursive: true});
const patchFile = path.join(root, 'tests/fixtures/data-migration/legacy-export-v1.patch');
const patch = await readFile(patchFile);
const digest = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
const inputs: {path: string; originalSha256: string; patchedSha256: string}[] = [];
const additions = [
  {path: 'apps/desktop/src-tauri/src/core/storage.rs', text: `
// Offline migration fixture bridge over the original unpublished startup owner.
#[cfg(test)]
pub(crate) fn migration_export_prepare(
    connection: Connection,
    path: &Path,
    log: research_data_runtime::RaftLog,
) -> Result<(Connection, research_data_runtime::RaftLog), StorageError> {
    let (connection, log) = startup::prepare(connection, path, Some(log))?;
    Ok((connection, log.ok_or(crate::data_interface::DataError::Unavailable)?))
}
`},
  {path: 'apps/desktop/src-tauri/src/core/storage_rollback_search_tests/upgrade.rs', text: `
#[path = "migration_export.rs"]
mod migration_export;
`},
];
for (const item of additions) {
  const source = await readFile(path.join(archive, item.path));
  const destination = path.join(original, item.path);
  const current = await readFile(destination);
  const patched = Buffer.concat([source, Buffer.from(item.text)]);
  assert.ok(digest(current) === digest(source) || digest(current) === digest(patched), 'isolated source contains unrelated edits');
  await writeFile(destination, patched);
  inputs.push({path: item.path, originalSha256: digest(source), patchedSha256: digest(patched)});
}
const helper = path.join(original, 'apps/desktop/src-tauri/src/core/storage_rollback_search_tests/migration_export.rs');
await rm(helper, {force: true});
await run('git', ['apply', '--unidiff-zero', patchFile], original);
const oldArtifacts = path.join(root, '.tmp/stages-1-2/original/ra-workbench');
await mkdir(path.join(original, '.dependencies/sdk'), {recursive: true});
await cp(path.join(oldArtifacts, '.dependencies/sdk/native'), path.join(original, '.dependencies/sdk/native'), {recursive: true});
await cp(path.join(oldArtifacts, '.dependencies/sdk/web'), path.join(original, '.dependencies/sdk/web'), {recursive: true});
const target = path.join(root, '.tmp/stages-3/cargo-target');
const existingTarget = process.env.RESEARCH_ASSISTANT_LEGACY_TARGET_CACHE;
if (existingTarget) {
  try {await stat(target);} catch {
    // macOS clonefile copies the immutable warmed cache without sharing writes.
    await mkdir(path.dirname(target), {recursive: true});
    await run('/bin/cp', ['-cR', existingTarget, target], root);
  }
}
const frontend = path.join(output, 'frontend');
await mkdir(frontend, {recursive: true});
await writeFile(path.join(frontend, 'index.html'), '<!doctype html><title>Offline historical migration fixture</title>\n');
const configuration = JSON.stringify({identifier: 'com.bowenxu.research-assistant.dev',
  build: {frontendDist: frontend}, bundle: {resources: [], macOS: {files: {
    'Frameworks/libresearch_semantic_engine.dylib': path.join(oldArtifacts, 'apps/desktop/src-tauri/.generated/semantic-engine/libresearch_semantic_engine.dylib'),
  }}}});
const cargoEnvironment = {...process.env,
  CARGO_HOME: path.join(root, '.cache/reference-toolchain/cargo-home'),
  CARGO_TARGET_DIR: target,
  CARGO_BUILD_JOBS: '4',
  TAURI_CONFIG: configuration,
  ORT_DISABLE_TELEMETRY: '1',
};
const startedAt = new Date().toISOString();
const started = performance.now();
const buildOutput = await run('/opt/homebrew/bin/cargo', ['test', '--locked', '--offline', '--lib', '--no-run',
  '--features', 'development-data', '--message-format=json'], path.join(original, 'apps/desktop/src-tauri'), cargoEnvironment);
let executable: string | undefined;
for (const line of buildOutput.split('\n')) {
  try {
    const record: unknown = JSON.parse(line);
    if (typeof record === 'object' && record !== null && 'reason' in record && record.reason === 'compiler-artifact'
      && 'target' in record && typeof record.target === 'object' && record.target !== null
      && 'name' in record.target && record.target.name === 'research_assistant_lib'
      && 'executable' in record && typeof record.executable === 'string') executable = record.executable;
  } catch { /* Cargo diagnostics outside the machine event stream stay in the build log. */ }
}
assert.ok(executable, 'historical test executable missing');
const binary = await readFile(executable);
const descriptor = {formatVersion: 1, kind: 'archived-production-runtime-fixture',
  runtimeRevision: 'c54f79601cc6bd5fb778b939535a4ef95dd32d70',
  executable, sha256: digest(binary), patchSha256: digest(patch), helperSha256: digest(await readFile(helper)),
  testName: 'storage::rollback_search_tests::upgrade::migration_export::legacy_tool',
  startedAt, buildMs: performance.now() - started, inputs};
await writeFile(path.join(output, 'descriptor.json'), JSON.stringify(descriptor, null, 2) + '\n');
console.log(JSON.stringify({executable, sha256: descriptor.sha256, buildMs: descriptor.buildMs}));

async function run(command: string, args: readonly string[], cwd: string,
  environment = process.env): Promise<string> {
  const child = spawn(command, [...args], {cwd, env: environment, stdio: ['ignore', 'pipe', 'pipe']});
  let stdout = '';
  const chunks: Buffer[] = [];
  child.stdout.setEncoding('utf8').on('data', chunk => {stdout += String(chunk);});
  child.stderr.on('data', chunk => {chunks.push(Buffer.from(chunk));});
  const exit = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject); child.once('exit', resolve);
  });
  await writeFile(path.join(output, 'build.log'), stdout + '\n' + Buffer.concat(chunks).toString('utf8'));
  if (exit !== 0) throw new Error('LEGACY_FIXTURE_PREPARATION_FAILED ' + command + ' ' + String(exit));
  return stdout;
}
