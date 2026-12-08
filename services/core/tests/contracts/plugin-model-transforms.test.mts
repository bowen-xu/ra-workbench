import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {ModelTransformError} from '../../src/plugin-data/model-transforms.mts';
import {PluginBackend} from '../../src/plugin-data/backend.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {code, fixture, sdk, start, writePackage} from './plugin-data-fixture.mts';
import {capability, observations, pureFixture, purePackage} from './plugin-model-transforms-fixture.mts';
import {until} from './word-model-transforms-fixture.mts';

const transformCode = (expected: string) => (cause: unknown) => cause instanceof ModelTransformError && cause.code === expected;

test('pure phases execute while the actual SQL owner is held and reject real read/write/participant protocol frames',
  {timeout: 30_000}, async t => {
    const f = await pureFixture(t), app = await start(t, f), data = await app.service.declaration(app.packages[0]!.packageKey);
    assert.ok(data);
    const invoke = (mode: string) => app.service.runModelTransform({packageKey: data.packageKey, capability, name: 'sample_pure', phase: 'prepare', payload: {mode}});
    {
      await using guard = await app.store.connection();
      assert.ok(guard.raw);
      assert.deepEqual(await invoke('pure'), {value: 'pure', echo: {mode: 'pure'}});
      for (const mode of ['read', 'write', 'participant']) {
        await assert.rejects(invoke(mode), cause => {
          assert.ok(cause instanceof ModelTransformError); assert.equal(cause.code, 'plugin_model_transform_protocol_invalid');
          assert.equal(cause.details.packageKey, data.packageKey); assert.equal(cause.details.name, 'sample_pure');
          assert.equal(cause.details.phase, 'prepare'); assert.equal(typeof cause.details.transformRequestId, 'string');
          return true;
        });
        // A refused child is disposed; the next explicit phase starts a clean child.
        assert.deepEqual(await invoke('pure'), {value: 'pure', echo: {mode: 'pure'}});
      }
    }
    const row = await app.store.query(db => db.get('select count(*) as n from plugin_operation_receipts'));
    assert.equal(BigInt(String(row?.n)), 0n);
  });

test('headless admission, normal/scope/background, Agent tools and cross-package reads cannot bypass a reserved pure phase',
  {timeout: 30_000}, async t => {
    const f = await pureFixture(t);
    const invalid = async () => {
      const catalog = new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog);
      try {
        const listing = await catalog.discover(); assert.equal(listing.packages.length, 1);
        await assert.rejects(service.declaration(listing.packages[0]!.packageKey), {code: 'plugin_data_declaration_invalid'});
      } finally {await service.shutdown(); await catalog[Symbol.asyncDispose]();}
    };
    const savedRequired = f.manifest.consumes.required;
    f.manifest.consumes.required = []; await writeFile(f.path, JSON.stringify(f.manifest)); await invalid();
    f.manifest.consumes.required = savedRequired;
    f.manifest.agent = {tools: [{name: 'bypass', description: 'must not call a reserved phase', parameters: {type: 'object'}, operation: 'prepare'}]};
    await writeFile(f.path, JSON.stringify(f.manifest)); await invalid();
    delete f.manifest.agent; await writeFile(f.path, JSON.stringify(f.manifest));
    await writePackage(join(f.packages, 'reader'), 'sample-reader', [], {capability: 'sample.reader', statements: {},
      operations: [['probe', 'read'], ['invoke', 'read']], participants: ['core.plugin-operations'], backend: `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async probe({callParticipant}) {return callParticipant('core.plugin-operations','probeRead',{capability:${JSON.stringify(capability)},operation:'prepare'});},
  async invoke({callParticipant}) {return callParticipant('core.plugin-operations','invokeRead',{capability:${JSON.stringify(capability)},operation:'prepare',payload:{}});},
},{input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`});
    const app = await start(t, f), packageKey = app.packages.find(item => (item.manifest as {id: string}).id === 'sample-pure')!.packageKey;
    const request = {packageKey, capability, operation: 'prepare', payload: {}};
    await assert.rejects(app.service.run(request), code('plugin_operation_unavailable', 'notStarted'));
    await assert.rejects(app.service.runBackgroundPhase(request), code('plugin_operation_unavailable', 'notStarted'));
    await assert.rejects(app.service.withReadScope(request, async () => null), code('plugin_operation_unavailable', 'notStarted'));
    assert.deepEqual(await app.run('probe', {}, undefined, 'sample-reader', 'sample.reader'), {available: false});
    await assert.rejects(app.run('invoke', {}, undefined, 'sample-reader', 'sample.reader'), code('capability_unavailable'));
    assert.deepEqual(await observations(f.observation), []);
  });

test('a canceled queued phase never dispatches; active timeout/cancel drain the real child and permit a later explicit call',
  {timeout: 30_000}, async t => {
    const f = await pureFixture(t), app = await start(t, f, 2_000), packageKey = app.packages[0]!.packageKey;
    const request = {packageKey, capability, name: 'sample_pure', phase: 'prepare' as const};
    const firstSignal = new AbortController();
    const first = app.service.runModelTransform({...request, payload: {mode: 'stall', tag: 'first'}, signal: firstSignal.signal});
    const firstRejected = assert.rejects(first, transformCode('plugin_model_transform_cancelled'));
    await until(async () => (await observations(f.observation)).length === 1);
    const queuedSignal = new AbortController();
    const queued = app.service.runModelTransform({...request, payload: {mode: 'pure', tag: 'never'}, signal: queuedSignal.signal});
    const queuedRejected = assert.rejects(queued, transformCode('plugin_model_transform_cancelled'));
    queuedSignal.abort(); await queuedRejected;
    assert.deepEqual(await observations(f.observation), [{mode: 'stall', tag: 'first'}]);
    firstSignal.abort(); await firstRejected;
    assert.deepEqual(await app.service.runModelTransform({...request, payload: {mode: 'pure', tag: 'after-cancel'}}),
      {value: 'pure', echo: {mode: 'pure', tag: 'after-cancel'}});
    await assert.rejects(app.service.runModelTransform({...request, payload: {mode: 'stall', tag: 'deadline'}}),
      transformCode('plugin_model_transform_timeout'));
    assert.deepEqual(await app.service.runModelTransform({...request, payload: {mode: 'pure', tag: 'after-timeout'}}),
      {value: 'pure', echo: {mode: 'pure', tag: 'after-timeout'}});
    assert.equal((await observations(f.observation)).some(value => typeof value === 'object' && value !== null && 'tag' in value && value.tag === 'never'), false);
  });

test('cancellation interrupts an actual cold backend waiting for hello and releases its owned child',
  {timeout: 30_000}, async t => {
    const f = await fixture(t), marker = join(f.root, 'cold-started');
    await purePackage(f, `#!/usr/bin/env node
import {writeFile} from 'node:fs/promises';
import {serveBackend} from ${JSON.stringify(sdk)};
await writeFile(${JSON.stringify(marker)}, 'waiting-before-ready');
setInterval(()=>{}, 1000);
await new Promise(()=>{});
await serveBackend({}, {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`);
    const app = await start(t, f), controller = new AbortController();
    const waiting = app.service.runModelTransform({packageKey: app.packages[0]!.packageKey, capability, name: 'sample_pure',
      phase: 'prepare', payload: {}, signal: controller.signal});
    const rejected = assert.rejects(waiting, transformCode('plugin_model_transform_cancelled'));
    await until(async () => {try {return await readFile(marker, 'utf8') === 'waiting-before-ready';} catch {return false;}});
    controller.abort(); await rejected;
    // shutdown joins the same slot after canceled startup rather than waiting for the ten-second hello limit.
    await app.close();
  });

test('a cancellation published after the real complete frame is received is checked before adopting its result',
  {timeout: 30_000}, async t => {
    const f = await pureFixture(t), app = await start(t, f), controller = new AbortController();
    const receive = PluginBackend.prototype.receive; let observedComplete = false;
    // A controlled receive boundary, not a claim that every natural scheduling race was exercised.
    t.mock.method(PluginBackend.prototype, 'receive', async function (this: PluginBackend, deadline: number, signal?: AbortSignal) {
      const frame = await receive.call(this, deadline, signal);
      if (frame.type === 'complete') {observedComplete = true; controller.abort();}
      return frame;
    });
    await assert.rejects(app.service.runModelTransform({packageKey: app.packages[0]!.packageKey, capability, name: 'sample_pure',
      phase: 'prepare', payload: {mode: 'pure'}, signal: controller.signal}), transformCode('plugin_model_transform_cancelled'));
    assert.equal(observedComplete, true);
  });
