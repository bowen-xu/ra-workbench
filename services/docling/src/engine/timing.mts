// Complete production docling-pdf 2.45.7 timing.rs (MIT).
import {flag} from './env.mts';
let active: boolean | undefined;
const stages = new Map<string, {nanos: bigint; calls: bigint}>();
export function enabled(): boolean {return active ??= flag('DOCLING_RS_TIMING');}
export function record(stage: string, nanos: bigint): void {
  if (!enabled()) return;
  const entry = stages.get(stage) ?? {nanos: 0n, calls: 0n}; entry.nanos += nanos; entry.calls++; stages.set(stage, entry);
}
export function timed<Value>(stage: string, operation: () => Value): Value {
  if (!enabled()) return operation();
  const start = process.hrtime.bigint();
  try {return operation();} finally {record(stage, process.hrtime.bigint() - start);}
}
export async function timedAsync<Value>(stage: string, operation: () => Promise<Value>): Promise<Value> {
  if (!enabled()) return operation();
  const start = process.hrtime.bigint();
  try {return await operation();} finally {record(stage, process.hrtime.bigint() - start);}
}
export function report(): void {
  if (!enabled()) return;
  const rows = [...stages].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .sort((a, b) => a[1].nanos > b[1].nanos ? -1 : a[1].nanos < b[1].nanos ? 1 : 0);
  const total = rows.reduce((sum, [, value]) => sum + value.nanos, 0n);
  console.error('=== DOCLING_RS timing (per stage, wall-clock) ===');
  for (const [stage, {nanos, calls}] of rows) {
    const milliseconds = Number(nanos) / 1e6, percent = total > 0n ? Number(nanos) / Number(total) * 100 : 0;
    console.error(`  ${stage.padEnd(22)} ${milliseconds.toFixed(1).padStart(9)} ms  ${percent.toFixed(1).padStart(5)}%  (${calls} calls)`);
  }
  console.error(`  ${'TOTAL (summed)'.padEnd(22)} ${(Number(total) / 1e6).toFixed(1).padStart(9)} ms`);
}
