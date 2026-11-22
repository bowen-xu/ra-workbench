import {execFileSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const samples = Number.parseInt(process.env.RA_PERFORMANCE_SAMPLES ?? '5', 10);
if (!Number.isSafeInteger(samples) || samples < 3 || samples > 20) throw new Error('ELECTRON_PERFORMANCE_SAMPLE_COUNT_INVALID');
const started = performance.now();
execFileSync(process.execPath, ['scripts/bundle-development.mts'], {cwd: root, stdio: 'ignore', env: {...process.env, CI: '1'}});
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-bootstrap-tests'], {cwd: root, stdio: 'ignore', env: {...process.env, CI: '1'}});
const preparationMs = performance.now() - started;
const command = path.join(root, 'services/core/lib/tests/contracts/electron-core-bootstrap.mjs');
const samplesMs: number[] = [];
for (let index = 0; index < samples; index++) {
  const sampleStarted = performance.now();
  execFileSync(process.execPath, ['--no-experimental-strip-types', command], {cwd: root, stdio: 'ignore',
    env: {...process.env, CI: '1', ORT_DISABLE_TELEMETRY: '1'}});
  samplesMs.push(performance.now() - sampleStarted);
}
function percentile(values: readonly number[], percentileValue: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * percentileValue) - 1)]!;
}
const result = {schemaVersion: 1, status: 'passed', date: new Date().toISOString(), platform: process.platform,
  arch: process.arch, node: process.version, cpu: os.cpus()[0]?.model ?? 'unknown', logicalCpus: os.cpus().length,
  preparationMs, samplesMs, summary: {count: samples, minMs: Math.min(...samplesMs), p50Ms: percentile(samplesMs, 0.5),
    p95Ms: percentile(samplesMs, 0.95), maxMs: Math.max(...samplesMs)}};
console.log(JSON.stringify(result));
