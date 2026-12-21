/** Real synthetic package + AppStore. File routing is internal-only while
 * product admission/capability remain closed; no installation claim. */
import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {TestContext} from 'node:test';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginBackend} from '../../src/plugin-data/backend.mts';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import type {RequestFileLease} from '../../src/plugin-data/file-results/lease.mts';
import type {ConnectionLease} from '../../src/plugin-data/slot-scheduler.mts';
import {exchangeFileResult, type FileResultLimits} from '../../src/plugin-data/file-results/exchange.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {fixture, sdk, writePackage} from './plugin-data-fixture.mts';

function recoveryRequired(cause: unknown, depth = 0): boolean {
  if (!(cause instanceof Error) || depth > 8) return false;
  return 'code' in cause && cause.code === 'data_recovery_required' || recoveryRequired(cause.cause, depth + 1)
    || cause instanceof AggregateError && cause.errors.some((item: unknown) => recoveryRequired(item, depth + 1));
}

export const FILE_BACKEND = `#!/usr/bin/env node
import {serveBackend,BackendFailure} from ${JSON.stringify(sdk)};
import {decodeJsonValue,encodeJsonValue} from ${JSON.stringify(new URL('./json-wire.js', sdk).href)};
let pings=0,files=0;
await serveBackend({
 async ping(){return {pings:++pings,files,pid:process.pid};},
 async file_list({payload,fileResult}){
  files++; if(payload.mode==='fail')throw new BackendFailure('sample_refused','original refusal',{safe:'retained'});
  if(payload.mode==='stall')await new Promise(()=>{});
  if(!fileResult)throw new BackendFailure('sample_file_mode_missing','file context required');
  await fileResult.open('source',[{kind:'text',value:payload.scope??'one'}]);
  const chunks=[];for(let b=await fileResult.read();b!==null;b=await fileResult.read())chunks.push(b);
  const input=Buffer.concat(chunks),values=[];
  for(let offset=0;offset<input.length;){const kind=input.readUInt8(offset),size=Number(input.readBigUInt64BE(offset+1));offset+=9;
   if(kind!==3)throw new BackendFailure('sample_column_type','original text column required');
   values.push(decodeJsonValue(input.subarray(offset,offset+size)));offset+=size;
  }
  const output=encodeJsonValue(values);
  for(let offset=0;offset<output.length;offset+=65536)await fileResult.write(output.subarray(offset,offset+65536));
  return null;
 }
},{input:process.stdin,write:bytes=>process.stdout.write(bytes)},{protocolVersion:2});
`;
export async function fileFixture(t: TestContext, backendSource = FILE_BACKEND, selectionComplete = true) {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample_file'), 'sample_file', [
    'create table sample_file__items(id text primary key, scope text not null, body text not null);',
  ], {backend: backendSource, backendProtocolVersion: 2,
    statements: {source: ['read', 'select body from sample_file__items where scope=?1 order by id', [['text', false]], [['text', false]]]},
    operations: [['file_list', 'read', 'exact-json'], ['ping', 'read', 'exact-json']]});
  const runtime = await openNoteProjectionRuntime(), catalog = new RuntimePluginCatalog(f.packages), service = new PluginDataService(catalog);
  const listing = await catalog.discover(), pluginData = (await Promise.all(listing.packages.map(item => service.declaration(item.packageKey)))).filter(item => item !== undefined);
  const store = await AppStore.openWithPaths({dataDirectory: f.data, agentConfigurationDirectory: join(f.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime, pluginData, pluginDataSelectionComplete: selectionComplete})); service.attach(store);
  const app = {store, catalog, service, packages: listing.packages}; let expectedRecoveryClose = false;
  f.closers.push(async () => {
    await service.shutdown(); const database = store.sharedAgentConnection();
    try {await database.close(); assert.equal(expectedRecoveryClose, false, 'the expected recovery failure must remain observable');}
    catch (cause) {
      if (!expectedRecoveryClose) throw cause;
      assert.ok(recoveryRequired(cause), 'close must preserve its actual recovery-required diagnostic');
      await database.raw.runForDrop(async connection => {assert.equal(connection.open, false, 'SQL must be physically closed before fixture deletion');});
      await database.owner?.close(false); // Confirm the same actual log owner, not a fake lease.
    }
    await catalog[Symbol.asyncDispose](); runtime.close();
  });
  const selected = app.packages[0]; assert.ok(selected);
  const data = await app.service.declaration(selected.packageKey); assert.ok(data);
  const status = app.store.pluginSchema(data.pluginId); assert.ok(status?.kind === 'ready');
  // The scheduler's slot state as the exchange sees it; the fixture serializes
  // calls and takes the guard (L3) before the exchange, as the scheduler does.
  const slot: {backend: PluginBackend | undefined; fileLease: RequestFileLease | undefined} = {backend: undefined, fileLease: undefined};
  slot.backend = await PluginBackend.start(app.catalog, data, undefined, undefined, owner => {slot.backend = owner;});
  let tail: Promise<void> = Promise.resolve();
  const serialized = <Value,>(action: () => Promise<Value>): Promise<Value> => {
    const next = tail.then(action); tail = next.then(() => undefined, () => undefined); return next;
  };
  f.closers.push(async () => {await slot.fileLease?.close(); await slot.backend?.shutdown();});
  const limits: FileResultLimits = {inputBytes: 64 * 1024 * 1024, outputBytes: 64 * 1024 * 1024, deadlineMs: 5000};
  const declaration = {name: 'fixture_file', capability: 'sample.storage', operation: 'file_list', statement: 'source'};
  const run = (payload: JsonValue = {}, change: Partial<FileResultLimits> = {}, signal?: AbortSignal) => serialized(async () => {
    if (slot.fileLease !== undefined) {
      throw new PluginDataError('plugin_file_cleanup_unconfirmed', '旧请求文件尚未确认清理，本次未取得数据库连接。', 'notStarted');
    }
    const guard = await app.store.connection();
    let released = false;
    const connection: ConnectionLease = {guard, async release() {if (released) return; released = true; await guard.close();}};
    try {
      return await exchangeFileResult(app.catalog, slot, connection, data, status, declaration,
        {packageKey: data.packageKey, capability: declaration.capability, operation: declaration.operation, payload, valueFormat: 'exact-json',
          ...(signal === undefined ? {} : {signal})}, {...limits, ...change});
    } finally {await connection.release().catch(() => undefined);}
  });
  const insert = async (id: string, body: string): Promise<void> => {
    const guard = await app.store.connection();
    try {await guard.raw.run('insert into sample_file__items values(?1,?2,?3)', id, 'one', body);} finally {await guard.close();}
  };
  let counter = 0;
  const ping = async (): Promise<JsonValue> => {
    const backend = slot.backend; assert.ok(backend); const id = `ordinary-${counter++}`;
    await backend.send({type: 'operation', id, operation: 'ping', access: 'read', payload: {}});
    const response = await backend.receive(Date.now() + 5000); assert.equal(response.type, 'complete');
    assert.ok(response.type === 'complete'); assert.equal(response.id, id); return response.result;
  };
  return {f, app, slot, data, pluginData, run, insert, ping, expectRecoveryClose() {expectedRecoveryClose = true;}};
}
