import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {TestContext} from 'node:test';

export class TempDir implements AsyncDisposable {
  private constructor(readonly path: string) {}
  static async create(t?: TestContext, prefix = 'ra-test-'): Promise<TempDir> {
    const dir = new TempDir(await mkdtemp(join(tmpdir(), prefix)));
    t?.after(() => dir[Symbol.asyncDispose]());
    return dir;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    await rm(this.path, {recursive: true, force: true});
  }
}
