// docling-core 2.45.7 env.rs production helpers (MIT).
import {readFileSync} from 'node:fs';
import {availableParallelism} from 'node:os';
const trim = (text: string): string => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const whitespace = (text: string): string[] => text.split(/\p{White_Space}+/u).filter(value => value !== '');
export function flag(key: string): boolean {
  const value = process.env[key]; if (value === undefined) return false;
  const spelling = trim(value).replace(/[A-Z]/g, character => character.toLowerCase());
  return !['', '0', 'false', 'no', 'off'].includes(spelling);
}
export function nonempty(key: string): string | null {const value = process.env[key]; return value === undefined ? null : trim(value) || null;}
export function unsigned(text: string, maximum = 0xffff_ffff_ffff_ffffn): bigint | null {
  if (!/^\+?[0-9]+$/u.test(text)) return null;
  const value = BigInt(text); return value <= maximum ? value : null;
}
export function positiveInteger(key: string): number | null {
  const raw = process.env[key]; if (raw === undefined) return null;
  const parsed = unsigned(trim(raw));
  return parsed !== null && parsed > 0 && parsed <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(parsed) : null;
}
let debug: boolean | undefined;
export function debugEnabled(): boolean {return debug ??= flag('DOCLING_RS_DEBUG');}
export function debugLog(...values: unknown[]): void {if (debugEnabled()) console.error(...values);}
function read(path: string): string | null {try {return readFileSync(path, 'utf8');} catch {return null;}}
export function parseCpuMax(text: string): bigint | null {
  const values = whitespace(text); if (values[0] === undefined || values[0] === 'max' || values[1] === undefined) return null;
  const quota = unsigned(values[0]), period = unsigned(values[1]);
  return quota === null || period === null || quota === 0n || period === 0n ? null : (quota + period - 1n) / period;
}
export function parseCfs(quotaText: string, periodText: string): bigint | null {
  const quota = unsigned(trim(quotaText), 0x7fff_ffff_ffff_ffffn), period = unsigned(trim(periodText), 0x7fff_ffff_ffff_ffffn);
  return quota === null || period === null || quota === 0n || period === 0n ? null : (quota + period - 1n) / period;
}
export function cgroupCpuQuota(): bigint | null {
  const v2 = read('/sys/fs/cgroup/cpu.max'); if (v2 !== null) return parseCpuMax(v2);
  for (const directory of ['/sys/fs/cgroup/cpu', '/sys/fs/cgroup/cpu,cpuacct']) {
    const quota = read(`${directory}/cpu.cfs_quota_us`), period = read(`${directory}/cpu.cfs_period_us`);
    if (quota !== null && period !== null) return parseCfs(quota, period);
  }
  return null;
}
export function cpuBudget(): number {
  let host: number; try {host = availableParallelism();} catch {host = 1;}
  const quota = cgroupCpuQuota(); return quota === null ? host : Math.max(1, Number(quota < BigInt(host) ? quota : BigInt(host)));
}
export function cgroupMemoryLimitMb(): bigint | null {
  for (const path of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    const value = read(path); if (value === null) continue;
    const text = trim(value); if (text === 'max') return null;
    const bytes = unsigned(text); return bytes === null || bytes >= 1n << 60n ? null : bytes / (1024n * 1024n);
  }
  return null;
}
export function rssMb(): bigint | null {
  const status = read('/proc/self/status'); if (status === null) return null;
  const line = status.split('\n').find(line => line.startsWith('VmRSS:')); if (line === undefined) return null;
  const value = whitespace(line)[1]; if (value === undefined) return null;
  const kilobytes = unsigned(value); return kilobytes === null ? null : kilobytes / 1024n;
}
