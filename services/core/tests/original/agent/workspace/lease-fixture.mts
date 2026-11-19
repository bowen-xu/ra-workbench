// Original lease/tests.rs manifest/input/store/retry_busy; actual owners, not lease mocks.
import {randomUUID} from 'node:crypto'; import * as fs from 'node:fs/promises'; import path from 'node:path'; import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises'; import {performance} from 'node:perf_hooks';
import {WorkspaceStore, WorkspaceLease, type WorkspaceInput} from '../../../../src/agent/workspace/lease.mts';
import {LeaseError} from '../../../../src/agent/workspace.mts';
import {version} from '../../../../src/agent/workspace/tree.mts';
import type {WorkspaceManifest} from '@research-assistant/agent-core/workspace';
import {NativeFile} from '../../../../src/agent/instructions/directory.mts';
import koffi from 'koffi';
export {fs, path, sleep, randomUUID, WorkspaceStore, WorkspaceLease, LeaseError};
export type Mutable<T> = T extends readonly (infer U)[] ? Mutable<U>[] : T extends object ? {-readonly [K in keyof T]: Mutable<T[K]>} : T;
export function manifest(): Mutable<WorkspaceManifest> {return {schema_version: 1, identity: {lease_id: randomUUID(), conversation_id: randomUUID(), turn_id: randomUUID(), environment_id: 'manuscript:test'}, files: [{file: {path: 'sections/main.tex', version: version(Buffer.from('user buffer'), false)}, source: {resource_id: 'manuscript:test/main', revision: 'disk:before-buffer', editor: null}}]};}
export function input(): Mutable<WorkspaceInput>[] {return [{path: 'sections/main.tex', bytes: Buffer.from('user buffer')}];}
export const error = (code: LeaseError['code']) => (cause: unknown): boolean => cause instanceof LeaseError && cause.code === code;
export async function retryBusy<T>(operation: () => Promise<T>): Promise<T> {const deadline = performance.now() + 3000; for (;;) {try {return await operation();} catch (cause) {if (!(cause instanceof LeaseError && cause.code === 'Busy' && performance.now() < deadline)) throw cause; await sleep(5);}}}
export class Fixture implements AsyncDisposable {
  private readonly owners: AsyncDisposable[] = [];
  private constructor(readonly root: string) {}
  static async new(): Promise<Fixture> {return new Fixture(await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'agent-workspace-'))));}
  own<T extends AsyncDisposable>(owner: T): T {this.owners.push(owner); return owner;}
  join(relative: string): string {return path.join(this.root, relative);}
  async store(): Promise<WorkspaceStore> {return this.own(await WorkspaceStore.open(this.root, () => undefined));}
  async [Symbol.asyncDispose](): Promise<void> {for (const owner of this.owners.reverse()) await owner[Symbol.asyncDispose](); await fs.rm(this.root, {recursive: true, force: true});}
}
export async function exists(filename: string): Promise<boolean> {try {await fs.stat(filename); return true;} catch {return false;}}
// Original test-only std::fs::File::try_clone and nix::mkfifo call the actual Unix syscalls.
function unix() {return koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');}
export function duplicate(file: NativeFile): NativeFile {const fd: number = unix().func('int dup(int fd)')(file.fd); if (fd < 0) throw new Error(`fixture dup errno ${koffi.errno()}`); return new NativeFile(fd);}
export function fifo(filename: string, mode = 0o400): void {const result: number = unix().func('int mkfifo(const char *path, unsigned int mode)')(filename, mode); if (result < 0) throw new Error(`fixture mkfifo errno ${koffi.errno()}`);}
