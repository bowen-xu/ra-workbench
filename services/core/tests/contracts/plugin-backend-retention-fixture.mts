import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import {PipeProcess, type ProcessSpec} from '../../src/agent/process.mts';
import {PluginBackend} from '../../src/plugin-data/backend.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import type {PluginData} from '../../src/plugin-data/declaration.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {fixture, sdk, writePackage, type Fixture} from './plugin-data-fixture.mts';

export interface SpawnedBackend {
  readonly child: PipeProcess;
  readonly directory: string;
}

export function backendSource(heartbeat: string): string {
  return `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
import {writeFileSync} from 'node:fs';
let counter=0;
setInterval(()=>writeFileSync(${JSON.stringify(heartbeat)},String(++counter)),20);
await serveBackend({async ping(){return null;}},{input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`;
}

export async function backendFixture(t: TestContext): Promise<{
  readonly f: Fixture; readonly catalog: RuntimePluginCatalog; readonly data: PluginData; readonly heartbeat: string;
}> {
  const f = await fixture(t), heartbeat = join(f.root, 'heartbeat.txt');
  await writePackage(join(f.packages, 'sample-child'), 'sample-child', [], {
    backend: backendSource(heartbeat), statements: {}, operations: [['ping', 'read']],
  });
  const catalog = new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog);
  f.closers.push(async () => {await service.shutdown(); await catalog[Symbol.asyncDispose]();});
  const selected = (await catalog.discover()).packages[0]; assert.ok(selected);
  const data = await service.declaration(selected.packageKey); assert.ok(data);
  return {f, catalog, data, heartbeat};
}

export async function captureBackend(t: TestContext, action: () => Promise<PluginBackend>): Promise<{
  readonly backend: PluginBackend; readonly process: SpawnedBackend;
}> {
  const original = PipeProcess.spawn, spawned: SpawnedBackend[] = [];
  const capture = t.mock.method(PipeProcess, 'spawn', (spec: ProcessSpec) => {
    const tuple = original(spec); spawned.push({child: tuple[0], directory: spec.directory}); return tuple;
  });
  const previousMode = process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE;
  process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE = 'process';
  let backend: PluginBackend;
  try {backend = await action();} finally {
    capture.mock.restore();
    if (previousMode === undefined) delete process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE;
    else process.env.RESEARCH_ASSISTANT_PLUGIN_BACKEND_MODE = previousMode;
  }
  assert.equal(spawned.length, 1); const observed = spawned[0]; assert.ok(observed);
  return {backend, process: observed};
}

/** Only this test-owned process is altered. The test replaces the whole async
 * dispose method, then restores it for controlled teardown. This does not prove
 * that a real PipeProcess/ProcessOwner cached rejection can recover. Deleting
 * our own Symbol method avoids Node MockTracker's inherited-method trap. */
export function restoreChild(child: PipeProcess): void {
  Reflect.deleteProperty(child, 'terminate'); Reflect.deleteProperty(child, Symbol.asyncDispose);
}

/** Injects failure before the real async disposal runs; restoreChild enables
 * test-owned teardown rather than retrying a cached ProcessOwner rejection. */
export function failTermination(child: PipeProcess, failure: Error): void {
  assert.equal(Object.hasOwn(child, 'terminate'), false);
  assert.equal(Object.hasOwn(child, Symbol.asyncDispose), false);
  Object.defineProperty(child, 'terminate', {configurable: true, value: () => {throw failure;}});
  Object.defineProperty(child, Symbol.asyncDispose, {configurable: true, value: async () => {throw failure;}});
}

async function heartbeat(file: string): Promise<number> {
  try {return Number(await readFile(file, 'utf8'));} catch {return 0;}
}

export async function advancing(file: string): Promise<void> {
  const before = await heartbeat(file), deadline = Date.now() + 2_000;
  while (await heartbeat(file) <= before) {
    assert.ok(Date.now() < deadline, 'the actual controlled child must keep executing');
    await delay(10);
  }
}
