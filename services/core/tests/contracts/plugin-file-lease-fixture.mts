import assert from 'node:assert/strict';
import type {BigIntStats, Stats, StatOptions} from 'node:fs';
import {mkdtemp, mkdir, open, rm, type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import os from 'node:os';
import type {TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {RequestFileLease, type FileResultBudget} from '../../src/plugin-data/file-results/lease.mts';
import {TemporaryDirectory} from '../../src/runtime-plugins/native/staging.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';

export const budget = {inputBytes: 4 * 1024 * 1024, outputBytes: 1024};
export async function fixture(t: TestContext): Promise<{
  readonly catalog: RuntimePluginCatalog;
  readonly db: WorkerConnection;
  readonly retainUnknown: Set<RequestFileLease>;
  readonly owners: RequestFileLease[];
  directoryReady(): boolean;
  directory(): string;
  create(limits?: FileResultBudget, publish?: (owner: RequestFileLease) => void): Promise<RequestFileLease>;
  prototype(): Promise<Pick<FileHandle, 'stat'>>;
}> {
  const root = await mkdtemp(join(os.tmpdir(), 'lease-fixture-'));
  await mkdir(join(root, 'packages'));
  const catalog = new RuntimePluginCatalog(join(root, 'packages'));
  const db = await WorkerConnection.open(join(root, 'data.sqlite'), {
    libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY),
  });
  const owners: RequestFileLease[] = [], retainUnknown = new Set<RequestFileLease>();
  let directory: string | undefined;
  const create = TemporaryDirectory.create;
  t.mock.method(TemporaryDirectory, 'create', async (...args: Parameters<typeof TemporaryDirectory.create>) => {
    const result = await create(...args);
    if (args[1] === 'research-native-input-') directory = result.path();
    return result;
  });
  t.after(async () => {
    await db.close();
    for (const owner of owners) {
      if (retainUnknown.has(owner)) await assert.rejects(owner.close());
      else await owner.close();
    }
    await catalog[Symbol.asyncDispose]();
    // Unknown request staging is intentionally outside this fixture root and
    // retained until the enclosing owned Node process actually exits.
    await rm(root, {recursive: true, force: true});
  });
  return {catalog, db, owners, retainUnknown,
    directoryReady() {return directory !== undefined;},
    directory() {assert.ok(directory); return directory;},
    create(limits = budget, publish) {
      return RequestFileLease.create(catalog, limits, owner => {owners.push(owner); publish?.(owner);});
    },
    async prototype() {
      const sample = await open(join(root, 'stat-prototype'), 'wx+', 0o600);
      const prototype: Pick<FileHandle, 'stat'> = Object.getPrototypeOf(sample); await sample.close(); return prototype;
    },
  };
}

export function observeStats(t: TestContext, prototype: Pick<FileHandle, 'stat'>,
  observe: (file: FileHandle, metadata: Stats | BigIntStats) => void | Promise<void>): {restore(): void} {
  const original = prototype.stat;
  function stat(this: FileHandle, options?: StatOptions & {bigint?: false}): Promise<Stats>;
  function stat(this: FileHandle, options: StatOptions & {bigint: true}): Promise<BigIntStats>;
  function stat(this: FileHandle, options?: StatOptions): Promise<Stats | BigIntStats>;
  async function stat(this: FileHandle, options?: StatOptions): Promise<Stats | BigIntStats> {
    const metadata = await original.call(this, options); assert.ok(metadata);
    await observe(this, metadata); return metadata;
  }
  const mock = t.mock.method(prototype, 'stat', stat);
  return {restore() {mock.mock.restore();}};
}
export async function waitFor(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!condition()) {assert.ok(Date.now() < deadline, label); await delay(1);}
}
export async function consume(lease: RequestFileLease): Promise<void> {
  for (;;) {if ((await lease.readInput()).eof) return;}
}
