import assert from 'node:assert/strict';
import {copyFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {CatalogInput, CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import * as sdk from '@research-assistant/workbench-backend-sdk';
import {fixture as databaseFixture} from './attachment-pdf-execution-fixture.mts';
import {literatureFixture, readManifest, array} from '../original/runtime-plugins/native/package-original-fixture.mts';
import {writeManifest} from '../original/runtime-plugins/native/catalog-package-original-fixture.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {CAPABILITY_ID as ATTACHMENTS_CAPABILITY} from '../../src/runtime-plugins/literature-attachments/resources.mts';
import {NativeHost} from '../../src/runtime-plugins/native/transport.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';

/** Real catalog/resource admission, Core SQLite/file owners; only the external RPC peer is synthetic. */
export async function fixture(t: TestContext, additionalCapabilities: readonly string[] = []) {
  const f = await databaseFixture(t); t.mock.restoreAll(); // Exercise the actual AppStore.connection conversion.
  const p = await literatureFixture(t, Buffer.from('synthetic transport fixture; never executed'));
  const directory = path.join(p.root.path, 'writing'), source = path.resolve('tests/fixtures/native-resources-v1/literature');
  for (const name of await readdir(source)) if (name.endsWith('.sql')) await copyFile(path.join(source, name), path.join(directory, 'data', name));
  const manifest = await readManifest(path.join(directory, 'manifest.json'));
  for (const id of [ATTACHMENTS_CAPABILITY, sdk.catalog.CAPABILITY_ID, sdk.catalog_save.CAPABILITY_ID, ...additionalCapabilities]) array(manifest.provides ?? null).push({id, version: 1n});
  const key = await writeManifest(p.root, p.catalog, manifest), owner = new LiteratureTraceService(p.catalog);
  const database = f.store.sharedAgentConnection(), originalLock = database.lock.bind(database);
  let held = 0, recoveries = 0, starts = 0, request = 0, disposed = 0;
  t.mock.method(database, 'lock', async () => {
    const guard = await originalLock(), close = guard.close.bind(guard), recover = guard.requireRecovery.bind(guard); let closed = false; held++;
    guard.close = async () => {try {await close();} finally {if (!closed) {closed = true; held--;}}};
    guard.requireRecovery = () => {recoveries++; recover();}; return guard;
  });
  const calls: CatalogInput[] = [], instance = 'synthetic-instance';
  let handler: (input: CatalogInput) => Promise<CatalogOutput> = async () => assert.fail('unexpected external RPC');
  const raw: unknown = Object.create(NativeHost.prototype); assert.ok(raw instanceof NativeHost); const host = raw;
  Object.assign(host, {
    packageKey: () => key, isFailed: () => false,
    requestIdentity: () => [instance, String(request)] as const,
    error: (code: string, message: string) => {const error = NativeHostError.forProfile(NativeProfile.SourceTrace, code, message).package(key); error.instanceId = instance; error.requestId = String(request); return error;},
    catalogCall: async (input: CatalogInput) => {
      assert.equal(held, 0, 'database guard must be released before external RPC');
      const probe = owner.hostMutex.tryAcquire(); if (probe !== null) {probe.release(); assert.fail('external RPC must retain the one host guard');}
      request++; calls.push(input); return handler(input);
    },
    finishFailed: async () => {disposed++;}, shutdown: async () => {disposed++;}, [Symbol.asyncDispose]: async () => {disposed++;},
  });
  t.mock.method(owner, 'ensureHost', async (actual: string) => {assert.equal(actual, key); starts++; owner.host = host; return host;});
  t.after(() => owner.shutdown());
  return {...f, owner, host, key, catalog: p.catalog, database, calls, instance,
    held: () => held, recoveries: () => recoveries, starts: () => starts, disposed: () => disposed,
    respond: (next: typeof handler) => {handler = next;},
    drain: async () => {const guard = await owner.doiOperations.write(); guard.release();},
  };
}

export async function rejected(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} return assert.fail('expected rejection');}
