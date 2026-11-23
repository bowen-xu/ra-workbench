import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp, mkdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readLegacyRuntimeDescriptor} from '../../services/core/src/migration/legacy-runtime-exporter.mts';

export const workbench = fileURLToPath(new URL('../../', import.meta.url));
export const descriptor = await readLegacyRuntimeDescriptor(path.join(workbench, '.tmp/stages-3/legacy-tool/descriptor.json'));
export const output = path.join(workbench, '.tmp/stages-3/data-migration-contract');

export async function runLegacy(mode: 'seed' | 'probe-old-writer', source: string, destination: string): Promise<unknown> {
  await mkdir(source, {recursive: true});
  await mkdir(destination, {recursive: true});
  const child = spawn(descriptor.executable, ['--exact', descriptor.testName, '--ignored', '--nocapture', '--test-threads=1'], {
    env: {...process.env, RA_LEGACY_MODE: mode, RA_LEGACY_SOURCE: source, RA_LEGACY_OUTPUT: destination},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let diagnostic = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {diagnostic = (diagnostic + String(chunk)).slice(-16000);});
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
  assert.equal(code, 0, diagnostic);
  assert.match(diagnostic, /test result: ok\. 1 passed/);
  if (mode === 'seed') {
    assert.match(diagnostic, /LEGACY_SEEDED/);
    return JSON.parse(await readFile(path.join(source, 'seed-receipt.json'), 'utf8')) as unknown;
  }
  assert.match(diagnostic, /LEGACY_WRITER_REFUSED/);
  const value: unknown = JSON.parse(await readFile(path.join(destination, 'old-writer.json'), 'utf8'));
  assert.ok(value && typeof value === 'object' && 'refused' in value && value.refused === true);
  return value;
}

export async function copyPair(source: string, destination: string): Promise<void> {
  await cp(source, destination, {recursive: true, errorOnExist: true, force: false});
}
