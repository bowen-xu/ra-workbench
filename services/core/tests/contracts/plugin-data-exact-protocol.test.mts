import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {encodeJsonValue, encodeCanonicalJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginTools} from '../../src/agent/plugin-tools.mts';
import {RunError} from '@research-assistant/agent-core/runner';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {createDefaultParticipantRegistry, ParticipantError} from '../../src/plugin-data/participants/index.mts';
import {fixture, MIGRATIONS, sdk, start, writePackage} from './plugin-data-fixture.mts';

const protocolSdk = import.meta.resolve('@research-assistant/workbench-backend-sdk/plugin-backend');
const jsonWire = import.meta.resolve('@research-assistant/workbench-backend-sdk/json-wire');
const backend = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(protocolSdk)};
import {decodeJsonValue, encodeJsonValue} from ${JSON.stringify(jsonWire)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async save({payload, write}) {
    await write('put', [text(payload.id), text(new TextDecoder().decode(encodeJsonValue(payload.value)))]);
    if (payload.fail) throw new BackendFailure('sample_rejected', 'rollback', {value: payload.value});
    return payload.value;
  },
  async load({payload, read}) {
    const row = (await read('get', [text(payload.id)]))[0];
    return row ? decodeJsonValue(new TextEncoder().encode(row[0].value)) : null;
  },
  async plain_write({write}) {await write('put',[text('bad'),text('must roll back')]);return {large:9007199254740993n};},
  async plain_write_zero({write}) {await write('put',[text('bad'),text('must roll back')]);return {zero:-0};},
  async plain_error({write}) {await write('put',[text('bad'),text('must roll back')]);throw new BackendFailure('sample_error','bad detail',{large:9007199254740993n});},
  async plain_error_zero({write}) {await write('put',[text('bad'),text('must roll back')]);throw new BackendFailure('sample_error','bad detail',{zero:-0});},
  async plain_read_bad() {return {large:9007199254740993n};},
  async plain_participant_input({callParticipant}) {return callParticipant('sample.probe','observe',{large:9007199254740993n});},
  async plain_participant_output({callParticipant}) {return callParticipant('sample.probe','answer',{});},
  async plain_participant_error({callParticipant}) {return callParticipant('sample.probe','reject',{});},
  async plain_swallow({write,callParticipant}) {await write('put',[text('bad'),text('must roll back')]);try {await callParticipant('sample.probe','answer',{});} catch {} return null;},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)}, {protocolVersion: 2});
`;
const reader = (version: 1 | 2) => `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(version === 2 ? protocolSdk : sdk)};
await serveBackend({
  async forward({payload, callParticipant}) {
    return callParticipant('core.plugin-operations', 'invokeRead', {capability: 'sample.exact', operation: 'load', payload, valueFormat:'exact-json'});
  },
  async forward_forged({payload, callParticipant}) {return callParticipant('core.plugin-operations', 'invokeRead', {capability:'sample.exact',operation:'load',payload,valueFormat:'exact-json'});},
  async unmarked({payload, callParticipant}) {return callParticipant('core.plugin-operations', 'invokeRead', {capability:'sample.exact',operation:'load',payload});},
  async probe_exact({callParticipant}) {return callParticipant('core.plugin-operations', 'probeRead', {capability:'sample.exact',operation:'load',valueFormat:'exact-json'});},
  async probe_forged({callParticipant}) {return callParticipant('core.plugin-operations', 'probeRead', {capability:'sample.exact',operation:'load',valueFormat:'exact-json'});},
  async probe_plain({callParticipant}) {return callParticipant('core.plugin-operations', 'probeRead', {capability:'sample.exact',operation:'load'});},
  async probe_normal_plain({callParticipant}) {return callParticipant('core.plugin-operations', 'probeRead', {capability:'sample.storage',operation:'list_notes'});},
  async probe_normal_exact({callParticipant}) {return callParticipant('core.plugin-operations', 'probeRead', {capability:'sample.storage',operation:'list_notes',valueFormat:'exact-json'});},
  async bad_format({callParticipant}) {return callParticipant('core.plugin-operations', 'probeRead', {capability:'sample.exact',operation:'load',valueFormat:'unknown'});},
  async forward_plain_bad({callParticipant}) {return callParticipant('core.plugin-operations', 'invokeRead', {capability:'sample.exact',operation:'plain_read_bad',payload:{}});},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)}${version === 2 ? ', {protocolVersion: 2}' : ''});
`;

test('an exact operation cannot be declared on a v1 backend', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'bad'), 'sample-bad', [], {backendProtocolVersion:1, operations:[['list_notes','read','exact-json']]});
  const catalog = new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog);
  t.after(async () => {await service.shutdown(); await catalog[Symbol.asyncDispose]();});
  const listing = await catalog.discover(); assert.equal(listing.packages.length, 1);
  await assert.rejects(service.declaration(listing.packages[0]!.packageKey),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_data_declaration_invalid');
});

test('protocol 2 keeps exact JSON across a real backend, SQLite, rollback and receipt replay', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'exact'), 'sample-exact', [
    'create table sample_exact__values (id text primary key, value text not null);',
  ], {backend, backendProtocolVersion: 2, capability: 'sample.exact', statements: {
    put: ['write', 'insert into sample_exact__values (id,value) values (?1,?2)', [['text', false], ['text', false]], []],
    get: ['read', 'select value from sample_exact__values where id = ?1', [['text', false]], [['text', false]]],
  }, operations: [['save', 'write', 'exact-json'], ['load', 'read', 'exact-json'], ['plain_write','write'], ['plain_write_zero','write'], ['plain_error','write'], ['plain_error_zero','write'], ['plain_read_bad','read'], ['plain_participant_input','read'], ['plain_participant_output','read'], ['plain_participant_error','read'], ['plain_swallow','write']],
    participants:['sample.probe'],
    agent: {tools: [{name:'lookup', description:'Read a synthetic value.', parameters:{type:'object'}, operation:'load'}]}});
  await writePackage(join(f.packages, 'legacy'), 'sample-notes', MIGRATIONS);
  for (const version of [1, 2] as const) await writePackage(join(f.packages, `reader-${version}`), `sample-reader-${version}`, [], {
    backend: reader(version), backendProtocolVersion: version, capability: `sample.reader-${version}`,
    participants: ['core.plugin-operations'], statements: {}, operations: [
      version === 2 ? ['forward','read','exact-json'] : ['forward','read'], ['forward_forged','read'], ['unmarked','read'],
      version === 2 ? ['probe_exact','read','exact-json'] : ['probe_exact','read'], ['probe_forged','read'], ['probe_plain','read'], ['probe_normal_plain','read'],
      version === 2 ? ['probe_normal_exact','read','exact-json'] : ['probe_normal_exact','read'], ['bad_format','read'], ['forward_plain_bad','read'],
    ],
  });
  let participantCalls=0;
  const participants=createDefaultParticipantRegistry();
  participants.register('sample.probe', {observe:{access:'read',async handle(){participantCalls++;return null;}}, answer:{access:'read',async handle(){participantCalls++;return {large:9007199254740993n};}}, reject:{access:'read',async handle(){participantCalls++;throw new ParticipantError('sample_error','bad detail',{large:9007199254740993n});}}});
  const app = await start(t, f, 5_000, {participants});
  assert.deepEqual(await app.run('put_note', {id: 'legacy', body: 'v1', expectedRevision: 0n}, 'old-receipt'), {id: 'legacy', revision: 1});
  const value = {large: 9007199254740993n, max: 18446744073709551615n, minusZero: -0, real: 1.5, nested: [1n, -1n]};
  const payload = {id: 'one', value};
  const run = (operation: string, input: JsonValue, requestId?: string) =>
    app.run(operation, input, requestId, 'sample-exact', 'sample.exact', 'exact-json');
  await assert.rejects(app.run('save', payload, 'no-marker', 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_transport_encoding_mismatch' && 'outcome' in cause && cause.outcome === 'notStarted');
  await assert.rejects(app.run('list_notes', {}, undefined, 'sample-notes', 'sample.storage', 'exact-json'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_transport_encoding_mismatch');
  await assert.rejects(app.run('plain_write', {large:9007199254740993n}, 'unsafe-input', 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe' && 'outcome' in cause && cause.outcome === 'notStarted');
  assert.equal(await app.store.query(async db => (await db.get<{c:number}>('select count(*) as c from sample_exact__values'))?.c), 0);
  const package_ = app.packages.find(item => (item.manifest as {id:string}).id === 'sample-exact')!;
  const data = await app.service.declaration(package_.packageKey); assert.ok(data);
  const tools = PluginTools.new(data, request => app.service.run(request)); assert.ok(tools);
  await assert.rejects(tools.authorizeAndExecute({callId:'agent',name:'sample-exact__lookup',namespace:null,arguments:{id:'one'}} as never),
    cause => cause instanceof RunError && cause.code === 'ToolUnavailable');
  const context = {application:{tryState: (name:string) => name === 'PluginDataService' ? app.service : null}} as unknown as CommandContext;
  const command = (value: JsonValue) => dispatchCoreCommand(context, 'wire', 'request_plugin_operation', encodeJsonValue(value));
  const base = {packageKey: package_.packageKey, capability:'sample.exact', operation:'load', payload:{id:'one'}};
  const unmarked = await command(base);
  assert.equal(unmarked.ok, false);
  if (!unmarked.ok && unmarked.error.kind === 'declared') assert.equal((decodeJsonValue(unmarked.error.bytes) as {code:string}).code, 'plugin_transport_encoding_mismatch');
  const badFormat = await command({...base, valueFormat:'bad'});
  assert.equal(badFormat.ok, false);
  if (!badFormat.ok && badFormat.error.kind === 'declared') assert.equal((decodeJsonValue(badFormat.error.bytes) as {code:string}).code, 'plugin_transport_payload_invalid');
  const marked = await command({...base, valueFormat:'exact-json'});
  assert.equal(marked.ok, true);
  if (marked.ok && marked.result.kind === 'json') assert.equal(decodeJsonValue(marked.result.bytes), null);
  const cache = await command({...base, capability:'core.cache', operation:'get', valueFormat:'exact-json'});
  assert.equal(cache.ok, false);
  if (!cache.ok && cache.error.kind === 'declared') assert.equal((decodeJsonValue(cache.error.bytes) as {code:string}).code, 'plugin_transport_payload_invalid');
  const legacyFallback = await command({...base, operation:'not_declared', valueFormat:'exact-json'});
  assert.equal(legacyFallback.ok, false);
  if (!legacyFallback.ok && legacyFallback.error.kind === 'declared') assert.equal((decodeJsonValue(legacyFallback.error.bytes) as {code:string}).code, 'plugin_operation_unavailable');
  assert.deepEqual(await run('save', payload, 'receipt-one'), value);
  assert.deepEqual(await run('save', payload, 'receipt-one'), value);
  assert.deepEqual(await run('load', {id: 'one'}), value);
  const exactWire = await command({...base, valueFormat:'exact-json'});
  assert.equal(exactWire.ok, true);
  if (exactWire.ok && exactWire.result.kind === 'json') assert.deepEqual(decodeJsonValue(exactWire.result.bytes), value);
  assert.deepEqual(await app.run('forward', {id: 'one'}, undefined, 'sample-reader-2', 'sample.reader-2','exact-json'), value);
  assert.deepEqual(await app.run('probe_exact', {}, undefined, 'sample-reader-2', 'sample.reader-2','exact-json'), {available:true});
  assert.deepEqual(await app.run('probe_plain', {}, undefined, 'sample-reader-2', 'sample.reader-2'), {available:false});
  assert.deepEqual(await app.run('probe_normal_plain', {}, undefined, 'sample-reader-2', 'sample.reader-2'), {available:true});
  assert.deepEqual(await app.run('probe_normal_exact', {}, undefined, 'sample-reader-2', 'sample.reader-2','exact-json'), {available:false});
  await assert.rejects(app.run('unmarked', {id:'one'}, undefined, 'sample-reader-2', 'sample.reader-2'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'capability_unavailable');
  await assert.rejects(app.run('bad_format', {}, undefined, 'sample-reader-2', 'sample.reader-2'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'invalid_input');
  await assert.rejects(app.run('forward', {id: 'one'}, undefined, 'sample-reader-1', 'sample.reader-1'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_transport_encoding_mismatch');
  await assert.rejects(app.run('probe_exact', {}, undefined, 'sample-reader-1', 'sample.reader-1'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_transport_encoding_mismatch');
  await assert.rejects(app.run('forward', {id:'one'}, undefined, 'sample-reader-2', 'sample.reader-2'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_transport_encoding_mismatch');
  for (const operation of ['forward_forged','probe_forged'] as const) {
    await assert.rejects(app.run(operation, {id:'one'}, undefined, 'sample-reader-2', 'sample.reader-2'),
      (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_transport_encoding_mismatch');
  }
  await run('save', {id: 'zero', value: {zero: -0}}, 'receipt-zero');
  await assert.rejects(app.run('forward', {id: 'zero'}, undefined, 'sample-reader-1', 'sample.reader-1'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_transport_encoding_mismatch');
  await assert.rejects(run('save', {id: 'two', value, fail: true}, 'receipt-fail'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'sample_rejected');
  assert.equal(await run('load', {id: 'two'}), null);
  for (const operation of ['plain_write','plain_write_zero','plain_error','plain_error_zero'] as const) {
    await assert.rejects(app.run(operation, {}, `unsafe-${operation}`, 'sample-exact', 'sample.exact'),
      (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe' && 'outcome' in cause && cause.outcome === 'rolledBack');
  }
  await assert.rejects(app.run('plain_participant_input', {}, undefined, 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe');
  assert.equal(participantCalls,0, 'unsafe input is refused before the participant runs');
  await assert.rejects(app.run('plain_participant_output', {}, undefined, 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe');
  assert.equal(participantCalls,1);
  await assert.rejects(app.run('plain_participant_error', {}, undefined, 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe');
  await assert.rejects(app.run('plain_swallow', {}, 'unsafe-swallow', 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe' && 'outcome' in cause && cause.outcome === 'rolledBack');
  await assert.rejects(app.run('forward_plain_bad', {}, undefined, 'sample-reader-2', 'sample.reader-2'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe');
  assert.equal(await run('load',{id:'bad'}),null, 'unsafe response and error rolled back their writes');
  const digest=createHash('sha256').update(encodeCanonicalJsonValue({operation:'plain_write',payload:{}})).digest('hex');
  await app.store.query(db=>db.run("insert into plugin_operation_receipts(plugin_id,request_id,operation,payload_sha256,result_json,created_at) values(?1,?2,?3,?4,?5,'2026-01-01')", ['sample-exact','old-exact-receipt','plain_write',digest,'{"large":9007199254740993}']));
  await assert.rejects(app.run('plain_write', {}, 'old-exact-receipt', 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe');
  await app.store.query(db=>db.run("insert into plugin_operation_receipts(plugin_id,request_id,operation,payload_sha256,result_json,created_at) values(?1,?2,?3,?4,?5,'2026-01-01')", ['sample-exact','old-zero-receipt','plain_write',digest,'{"zero":-0.0}']));
  await assert.rejects(app.run('plain_write', {}, 'old-zero-receipt', 'sample-exact', 'sample.exact'),
    (cause: unknown) => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'plugin_backend_value_unsafe');
  await app.close();
  const reopened = await start(t, f);
  assert.deepEqual(await reopened.run('load', {id: 'one'}, undefined, 'sample-exact', 'sample.exact', 'exact-json'), value);
  assert.deepEqual(await reopened.run('save', payload, 'receipt-one', 'sample-exact', 'sample.exact', 'exact-json'), value);
});
