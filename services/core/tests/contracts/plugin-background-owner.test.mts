import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {test} from 'node:test';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginBackgroundWork} from '../../src/plugin-data/background-work.mts';
import type {PluginDataService} from '../../src/plugin-data/service.mts';

type Row = {requestId:string;workId:string;fingerprint:string;status:'active'|'failed'|'succeeded';value?:JsonValue;error?:JsonValue};

test('background owner joins observers, retains work after cancellation, and replays or retries the correct attempt', async () => {
  const gates: Array<() => void> = [], requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    gates.push(() => {response.statusCode = request.url === '/fail' ? 404 : 200; response.end('{}');});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const rows = new Map<string, Row>();
  const phaseCalls: string[] = [];
  const fake = {
    declaration: async () => ({participants:['core.http'],backgroundWork:[{name:'fetch',capability:'plugin.example',start:'start',advance:'advance',inspect:'inspect'}]}),
    runBackgroundPhase: async ({operation,payload}: {operation:string;payload:JsonValue}) => {
      assert.ok(isJsonObject(payload));
      phaseCalls.push(operation);
      if (operation === 'inspect') {
        const row = typeof payload.workId === 'string' ? rows.get(payload.workId)
          : [...rows.values()].findLast(item => item.requestId === payload.requestId);
        return row ?? {status:'missing'};
      }
      if (operation === 'start') {
        assert.ok(typeof payload.requestId === 'string'); assert.ok(typeof payload.workId === 'string'); assert.ok(typeof payload.fingerprint === 'string');
        assert.ok(isJsonObject(payload.input));
        if (payload.input.route === 'settled-race') {
          const row: Row = {requestId:payload.requestId,workId:'already-committed',fingerprint:payload.fingerprint,status:'succeeded',value:{attempt:'already-committed'}};
          rows.set(row.workId,row);
          return {kind:'done',workId:row.workId,value:row.value};
        }
        if (payload.input.route === 'active-race') {
          rows.set('other-active',{requestId:payload.requestId,workId:'other-active',fingerprint:payload.fingerprint,status:'active'});
          return {kind:'active',workId:'other-active'};
        }
        const row: Row = {requestId:payload.requestId,workId:payload.workId,fingerprint:payload.fingerprint,status:'active'};
        rows.set(row.workId,row);
        return {kind:'http',workId:row.workId,request:{url:`http://127.0.0.1:${address.port}/${String(payload.input.route)}`,accept:'application/json',maxBytes:1024n}};
      }
      assert.equal(operation,'advance'); assert.equal(payload.phase,1);
      assert.ok(typeof payload.workId === 'string');
      const row = rows.get(payload.workId); assert.ok(row);
      assert.ok(isJsonObject(payload.response));
      if (payload.response.ok === false) {
        row.status = 'failed'; row.error = {code:'synthetic_failure',message:'HTTP failed',details:{attempt:row.workId}};
        return {kind:'failed',error:row.error};
      }
      row.status = 'succeeded'; row.value = {attempt:row.workId};
      return {kind:'done',value:row.value};
    },
  } as unknown as PluginDataService;
  const owner = new PluginBackgroundWork(fake);
  const base = {packageKey:'synthetic-package',instanceId:'instance-one',capability:'plugin.example',name:'fetch'};
  owner.openPackage(base.packageKey,base.instanceId);
  const waitForRequest = async (count:number) => {while (requests.length < count) await new Promise(resolve => setImmediate(resolve));};
  try {
    const request = {...base,requestId:'first',input:{route:'ok'}};
    const [ticket,joined] = await Promise.all([owner.start(request),owner.start(request)]);
    assert.equal(ticket.workId,joined.workId);
    await waitForRequest(1);
    const abort = new AbortController(), stopped = owner.wait(ticket,abort.signal);
    abort.abort(new Error('observation stopped'));
    await assert.rejects(stopped,/observation stopped/);
    await assert.rejects(owner.start({...request,input:{route:'different'}}), {code:'plugin_operation_request_reused'});
    gates.shift()?.();
    assert.deepEqual(await owner.wait(ticket),{attempt:ticket.workId});
    assert.equal((await owner.start(request)).workId,ticket.workId);
    assert.equal(requests.length,1);

    const failure = {...base,requestId:'failure',input:{route:'fail'}};
    const first = await owner.start(failure); await waitForRequest(2); gates.shift()?.();
    await assert.rejects(owner.wait(first),{code:'synthetic_failure',outcome:'committed'});
    const second = await owner.start(failure); assert.notEqual(second.workId,first.workId);
    await waitForRequest(3); gates.shift()?.();
    await assert.rejects(owner.wait(second),{code:'synthetic_failure',outcome:'committed'});
    await assert.rejects(owner.wait(first),{code:'synthetic_failure',outcome:'committed'});

    const pending = await owner.start({...base,requestId:'closing',input:{route:'ok'}}); await waitForRequest(4);
    let closed = false; const closing = owner.closePackage(base.packageKey,base.instanceId).then(() => {closed = true;});
    await assert.rejects(owner.start({...base,requestId:'late',input:{route:'ok'}}),{code:'plugin_data_stopping'});
    assert.throws(() => owner.openPackage(base.packageKey,'instance-two'),{code:'plugin_background_instance_stale'});
    assert.equal(closed,false); gates.shift()?.();
    await owner.wait(pending); await closing; assert.equal(closed,true);
    owner.openPackage(base.packageKey,'instance-two');
    assert.throws(() => owner.openPackage(base.packageKey,base.instanceId),{code:'plugin_background_instance_stale'});
    await assert.rejects(owner.closePackage(base.packageKey,base.instanceId),{code:'plugin_background_instance_stale'});
    await assert.rejects(owner.start({...base,requestId:'stale',input:{route:'ok'}}),{code:'plugin_data_stopping'});
    const current = {...base,instanceId:'instance-two'};

    const raced = await owner.start({...current,requestId:'settled-race',input:{route:'settled-race'}});
    assert.equal(raced.workId,'already-committed');
    assert.deepEqual(await owner.wait(raced),{attempt:'already-committed'});
    await assert.rejects(owner.start({...current,requestId:'active-race',input:{route:'active-race'}}),{code:'plugin_background_work_unknown',outcome:'unknown'});

    rows.set('cold',{requestId:'interrupted',workId:'cold',fingerprint:'previous',status:'active'});
    const afterRestart = new PluginBackgroundWork(fake);
    afterRestart.openPackage(base.packageKey,'instance-after-restart');
    await assert.rejects(afterRestart.start({...base,instanceId:'instance-after-restart',requestId:'interrupted',input:{route:'ok'}}),{code:'plugin_background_work_unknown',outcome:'unknown'});
    assert.equal(requests.length,4);
    assert.ok(phaseCalls.includes('inspect'));
    await owner.shutdown(); await afterRestart.shutdown();
  } finally {
    for (const release of gates) release();
    await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('retired instance history is bounded without allowing an old instance to reopen', async () => {
  const owner = new PluginBackgroundWork({} as PluginDataService);
  for (let index = 0; index < 1024; index++) {
    const instanceId = `instance-${index}`;
    owner.openPackage('synthetic-package',instanceId);
    await owner.closePackage('synthetic-package',instanceId);
  }
  assert.throws(() => owner.openPackage('synthetic-package','instance-0'),{code:'plugin_background_instance_stale'});
  assert.throws(() => owner.openPackage('synthetic-package','instance-over-limit'),{code:'plugin_background_work_capacity'});
  for (let index = 0; index < 255; index++) owner.openPackage(`package-${index}`,'instance');
  assert.throws(() => owner.openPackage('package-over-limit','instance'),{code:'plugin_background_work_capacity'});
  await owner.shutdown();
});

test('closing a webview lifetime retires idle background owners and lets the reloaded webview wait for in-flight settlement', async () => {
  const gates: Array<() => void> = [], requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    gates.push(() => {response.statusCode = 200; response.end('{}');});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const rows = new Map<string, Row>();
  const fake = {
    declaration: async () => ({participants:['core.http'],backgroundWork:[{name:'fetch',capability:'plugin.example',start:'start',advance:'advance',inspect:'inspect'}]}),
    runBackgroundPhase: async ({operation,payload}: {operation:string;payload:JsonValue}) => {
      assert.ok(isJsonObject(payload));
      if (operation === 'inspect') {
        const row = typeof payload.workId === 'string' ? rows.get(payload.workId)
          : [...rows.values()].findLast(item => item.requestId === payload.requestId);
        return row ?? {status:'missing'};
      }
      if (operation === 'start') {
        assert.ok(typeof payload.requestId === 'string' && typeof payload.workId === 'string' && typeof payload.fingerprint === 'string');
        const row: Row = {requestId:payload.requestId,workId:payload.workId,fingerprint:payload.fingerprint,status:'active'};
        rows.set(row.workId,row);
        return {kind:'http',workId:row.workId,request:{url:`http://127.0.0.1:${address.port}/ok`,accept:'application/json',maxBytes:1024n}};
      }
      assert.equal(operation,'advance');
      assert.ok(typeof payload.workId === 'string');
      const row = rows.get(payload.workId); assert.ok(row);
      row.status = 'succeeded'; row.value = {attempt:row.workId};
      return {kind:'done',value:row.value};
    },
  } as unknown as PluginDataService;
  const owner = new PluginBackgroundWork(fake);
  const packageKey = 'reloaded-package';
  const waitForRequest = async (count: number) => {while (requests.length < count) await new Promise(resolve => setImmediate(resolve));};
  try {
    // 1. Idle reload: old webview closes without calling closePackage; new webview reopens immediately.
    const webview1 = new AbortController();
    await owner.openPackageForLifetime(packageKey, 'wv1-instance', webview1.signal);
    webview1.abort();
    const webview2 = new AbortController();
    await owner.openPackageForLifetime(packageKey, 'wv2-instance', webview2.signal);
    // Fencing remains enforced: retired instance ID and already-closed webview are rejected.
    await assert.rejects(owner.openPackageForLifetime(packageKey, 'wv1-instance', webview2.signal), {code: 'plugin_background_instance_stale'});
    await assert.rejects(owner.openPackageForLifetime(packageKey, 'late-wv1-instance', webview1.signal), {code: 'plugin_data_stopping'});

    // 2. Reload while background work is in flight, plus a rapid double-reload before settlement.
    const pending = await owner.start({packageKey, instanceId: 'wv2-instance', capability: 'plugin.example', name: 'fetch', requestId: 'in-flight', input: {}});
    await waitForRequest(1);
    webview2.abort();
    const webview3 = new AbortController();
    const webview4 = new AbortController();
    let webview4Opened = false;
    const opening3 = owner.openPackageForLifetime(packageKey, 'wv3-instance', webview3.signal);
    const opening4 = owner.openPackageForLifetime(packageKey, 'wv4-instance', webview4.signal).then(() => {webview4Opened = true;});
    // Rapid second reload cancels webview3 cleanly without disturbing accepted work or webview4.
    webview3.abort();
    await assert.rejects(opening3, {code: 'plugin_data_stopping'});
    assert.equal(webview4Opened, false);
    gates.shift()?.();
    assert.deepEqual(await owner.wait(pending), {attempt: pending.workId});
    await opening4;
    assert.equal(webview4Opened, true);

    // 3. Reload mid-explicit-deactivation: strict fence holds until webview aborts, then next webview takes over cleanly.
    const pending2 = await owner.start({packageKey, instanceId: 'wv4-instance', capability: 'plugin.example', name: 'fetch', requestId: 'mid-close', input: {}});
    await waitForRequest(2);
    const explicitClose = owner.closePackage(packageKey, 'wv4-instance');
    assert.throws(() => owner.openPackage(packageKey, 'same-webview-overlap'), {code: 'plugin_background_instance_stale'});
    webview4.abort();
    const webview5 = new AbortController();
    const opening5 = owner.openPackageForLifetime(packageKey, 'wv5-instance', webview5.signal);
    gates.shift()?.();
    await Promise.all([owner.wait(pending2), explicitClose, opening5]);
    await owner.closePackage(packageKey, 'wv5-instance');
    await owner.shutdown();
  } finally {
    for (const release of gates) release();
    await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
