import {execFileSync} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const samples = Number.parseInt(process.env.RA_PERFORMANCE_SAMPLES ?? '10', 10);
if (!Number.isSafeInteger(samples) || samples < 3 || samples > 50) throw new Error('PERFORMANCE_SAMPLE_COUNT_INVALID');
const selection = process.argv[2] ?? 'all';
const commands: Record<string, readonly [string, readonly string[]]> = {
  core: [process.execPath, ['scripts/build-core-runtime.mts', '--incremental']],
  renderer: [process.execPath, ['scripts/build-desktop-renderer.mts']],
};
const selected = selection === 'all' ? Object.keys(commands) : [selection];
if (selected.some(name => commands[name] === undefined)) throw new Error('PERFORMANCE_SELECTION_INVALID');

function percentile(values: readonly number[], percentileValue: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * percentileValue) - 1)]!;
}
function run(command: readonly [string, readonly string[]]): number {
  const started = performance.now();
  execFileSync(command[0], command[1], {cwd: root, stdio: 'ignore', env: {...process.env, CI: '1'}});
  return performance.now() - started;
}
const results: Record<string, {warmupMs: number; samplesMs: number[]; summary: {count: number; minMs: number; p50Ms: number; p95Ms: number; maxMs: number}}> = {};
for (const name of selected) {
  const command = commands[name]!;
  const warmupMs = run(command);
  const samplesMs = Array.from({length: samples}, () => run(command));
  results[name] = {warmupMs, samplesMs, summary: {count: samples, minMs: Math.min(...samplesMs),
    p50Ms: percentile(samplesMs, 0.5), p95Ms: percentile(samplesMs, 0.95), maxMs: Math.max(...samplesMs)}};
}
const result = {schemaVersion: 1, status: 'passed', date: new Date().toISOString(), platform: process.platform,
  arch: process.arch, node: process.version, cpu: os.cpus()[0]?.model ?? 'unknown', logicalCpus: os.cpus().length,
  selection, results};
const output = path.join(root, '.tmp/stages-1-2/typescript-performance.json');
await mkdir(path.dirname(output), {recursive: true});
await writeFile(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
