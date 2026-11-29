import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = path.join(root, '.tmp/stages-3/data-runtime-package');
await rm(directory, {recursive: true, force: true}); await mkdir(directory, {recursive: true});
await run('pnpm', ['build:data-runtime'], root);
await run('pnpm', ['pack', '--pack-destination', directory], path.join(root, 'packages/data-runtime'));
const archive = path.join(directory, 'research-assistant-data-runtime-0.8.0.tgz');
const consumer = path.join(directory, 'consumer'); await mkdir(consumer);
await writeFile(path.join(consumer, 'package.json'), JSON.stringify({name: 'data-runtime-external-contract', private: true,
  type: 'module', dependencies: {'@research-assistant/data-runtime': 'file:' + archive}}, null, 2) + '\n');
await run('pnpm', ['install', '--ignore-workspace', '--offline', '--ignore-scripts', '--lockfile=false'], consumer);
await writeFile(path.join(consumer, 'consumer.mts'), `import {Coordinator, CodecCounters, DataRuntimeError} from '@research-assistant/data-runtime';
import type {DurableLog, Projector, InspectionSnapshot, AdmissionGuard} from '@research-assistant/data-runtime';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import type {MaterializedPrefixProof} from '@research-assistant/data-runtime/sqlite';
import {randomUUID} from 'node:crypto';
import {createHash} from 'node:crypto';
const epoch = randomUUID();
const proof: MaterializedPrefixProof = {epoch, migrationId: randomUUID(), position: 9007199254740993n,
  sqlDurablePosition: 9007199254740993n, retentionSafePosition: 9007199254740993n,
  snapshotSha256: createHash('sha256').update('public-consumer-synthetic').digest('hex')};
const log: DurableLog = await SqliteLog.restoreMaterializedPrefix('./consumer.sqlite', proof);
if ((await log.head()).position !== proof.position) throw new Error('EXTERNAL_EXACT_INT64_FAILED');
await log.close();
if (typeof Coordinator.openObserved !== 'function' || new CodecCounters().snapshot().recordDecodes !== 0n
  || new DataRuntimeError('safe').code !== 'safe') throw new Error('EXTERNAL_PUBLIC_EXPORT_FAILED');
const wrapped = new DataRuntimeError('data_projection_failed', {phase: 'state', cause: Object.assign(new Error('synthetic io'), {
  code: 'SQLITE_IOERR', operation: 'step', errno: 778,
})});
if (wrapped.underlyingCode !== 'SQLITE_IOERR' || wrapped.underlyingOperation !== 'step' || wrapped.underlyingExtendedCode !== 778)
  throw new Error('EXTERNAL_NATIVE_SQL_DIAGNOSTIC_FAILED');
console.log('EXTERNAL_DATA_RUNTIME_OK');
`);
const tsc = path.join(root, 'node_modules/typescript/bin/tsc');
await run(process.execPath, [tsc, '--noEmit', '--strict', '--module', 'nodenext', '--target', 'es2023',
  '--types', 'node', '--skipLibCheck', 'false', 'consumer.mts'], consumer);
const stdout = await run(process.execPath, ['consumer.mts'], consumer); assert.match(stdout, /EXTERNAL_DATA_RUNTIME_OK/);
const manifest: unknown = JSON.parse(await readFile(path.join(consumer, 'node_modules/@research-assistant/data-runtime/package.json'), 'utf8'));
await writeFile(path.join(directory, 'receipt.json'), JSON.stringify({passed: true, archive, manifest}, null, 2) + '\n');
console.log(JSON.stringify({passed: true, receipt: path.join(directory, 'receipt.json')}));

async function run(command: string, args: readonly string[], cwd: string): Promise<string> {
  const child = spawn(command, [...args], {cwd, stdio: ['ignore', 'pipe', 'pipe']}); let stdout = ''; let stderr = '';
  child.stdout.on('data', value => {stdout += String(value);}); child.stderr.on('data', value => {stderr += String(value);});
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});
  assert.equal(code, 0, command + ' ' + args.join(' ') + '\n' + stdout + '\n' + stderr); return stdout;
}
