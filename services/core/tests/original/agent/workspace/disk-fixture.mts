// Original workspace/disk/tests.rs Fixture/version, Workbench c54f796.
import {createHash, randomUUID} from 'node:crypto';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {type FileVersion} from '@research-assistant/agent-core/workspace';
import {DiskError, DiskTarget} from '../../../../src/agent/workspace/disk.mts';
export {fs, path, randomUUID, DiskError, DiskTarget};
export const bytes = (value: string | Uint8Array): Buffer => Buffer.from(value);
export const digest = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
export function version(value: string | Uint8Array, executable: boolean): FileVersion {const data = bytes(value); return {sha256: digest(data), byte_size: BigInt(data.length), executable};}
export const error = (code: DiskError['code']) => (cause: unknown): boolean => cause instanceof DiskError && cause.code === code;
export class Fixture implements AsyncDisposable {
  private readonly targets: DiskTarget[] = [];
  private constructor(readonly root: string) {}
  static async new(): Promise<Fixture> {const root = path.join(tmpdir(), `agent-disk-${randomUUID()}`); await fs.mkdir(root); return new Fixture(await fs.realpath(root));}
  join(name: string): string {return path.join(this.root, name);}
  async target(relative: string): Promise<DiskTarget> {const target = await DiskTarget.open(this.root, relative); this.targets.push(target); return target;}
  async [Symbol.asyncDispose](): Promise<void> {await Promise.allSettled(this.targets.reverse().map(target => target.close())); await fs.rm(this.root, {recursive: true, force: true}).catch(() => undefined);}
}
// Rust Path::exists follows links and returns false on metadata errors.
export async function exists(filename: string): Promise<boolean> {try {await fs.stat(filename); return true;} catch {return false;}}
const report = process.report.getReport();
const header = typeof report === 'object' && report !== null && 'header' in report ? report.header : null;
// Original cfg(any(target_os="macos",all(target_os="linux",target_env="gnu"))).
export const mutateAvailable = process.platform === 'darwin' || process.platform === 'linux' && header !== null && typeof header === 'object' && 'glibcVersionRuntime' in header;
