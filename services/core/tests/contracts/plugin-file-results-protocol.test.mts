import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {RequestFileLease} from '../../src/plugin-data/file-results/lease.mts';
import type {Statement} from '../../src/storage/connection.mts';
import {fileFixture, FILE_BACKEND} from './plugin-file-results-fixture.mts';
import {sdk} from './plugin-data-fixture.mts';

for (const phase of ['receive', 'send', 'spool'] as const) for (const userCancel of [false, true]) {
  test(`${phase} ${userCancel ? 'user cancellation' : 'internal timeout'} keeps its own diagnostic and waits for fd settlement`, async t => {
    const f = await fileFixture(t), controller = new AbortController();
    const backend = f.slot.backend; assert.ok(backend);
    if (phase === 'spool') await f.insert('a', JSON.stringify('x'.repeat(32 * 1024 * 1024)));
    let timer: NodeJS.Timeout | undefined;
    let restore: (() => void) | undefined;
    if (phase === 'send') {
      const send = backend.send.bind(backend);
      const slow = t.mock.method(backend, 'send', async (...args: Parameters<typeof send>) => {
        if (args[0].type === 'fileOperation') {if (userCancel) timer = setTimeout(() => controller.abort(), 10); await delay(150);}
        await send(...args);
      }); restore = () => slow.mock.restore();
    } else if (phase === 'spool' && userCancel) {
      const open = RequestFileLease.prototype.openInput;
      const cancelling = t.mock.method(RequestFileLease.prototype, 'openInput', function(this: RequestFileLease, statement: Statement, signal?: AbortSignal) {
        const task = open.call(this, statement, signal); timer = setTimeout(() => controller.abort(), 5); return task;
      }); restore = () => cancelling.mock.restore();
    } else if (phase === 'receive' && userCancel) {
      const receive = backend.receive.bind(backend);
      const cancelling = t.mock.method(backend, 'receive', (...args: Parameters<typeof receive>) => {
        timer = setTimeout(() => controller.abort(), 10); return receive(...args);
      }); restore = () => cancelling.mock.restore();
    }
    try {
      await assert.rejects(f.run(phase === 'receive' ? {mode: 'stall'} : {}, {deadlineMs: userCancel ? 5000 : 80}, controller.signal), error =>
        error instanceof PluginDataError && error.code === (userCancel ? 'plugin_backend_cancelled' : 'plugin_backend_timeout') && error.cause !== undefined);
      assert.equal(f.slot.fileLease, undefined);
      const guard = await f.app.store.connection(); await guard.close();
    } finally {if (timer !== undefined) clearTimeout(timer); restore?.();}
  });
}

test('a buffered tail is rejected by the next request id without claiming future-tail detection before the first reply', async t => {
  const tail = FILE_BACKEND.replace('serveBackend,BackendFailure', 'serveBackend,BackendFailure,decodeBackendMessage,encodeFrame')
    .replace('write:bytes=>process.stdout.write(bytes)', `write:bytes=>{process.stdout.write(bytes);
      const frame=decodeBackendMessage(bytes.subarray(0,-1),2);
      if(frame.type==='complete'&&frame.result===null)process.stdout.write(encodeFrame({type:'complete',id:frame.id,result:null},2));}`);
  const f = await fileFixture(t, tail); await f.insert('a', '{"value":1}');
  assert.deepEqual(await f.run(), [{value: 1n}]);
  // The first reply is already valid and published; later or buffered frames
  // cannot be retroactively excluded. The next owner refuses the old id.
  await assert.rejects(f.run(), error => error instanceof PluginDataError && error.code === 'plugin_backend_protocol_invalid');
  assert.equal(f.slot.backend?.usable, false); assert.equal(f.slot.fileLease, undefined);
});

for (const type of ['writeBeforeOpen', 'wrongStatement', 'wrongSequence'] as const) test(`${type} raw package frame is refused before publishing a partial result`, async t => {
  const source = `#!/usr/bin/env node
import {FrameReader,decodeHostMessage,encodeFrame} from ${JSON.stringify(sdk)};
const reader=new FrameReader();for await(const chunk of process.stdin)for(const raw of reader.push(chunk)){
 const frame=decodeHostMessage(raw,2);if(frame.type==='hello')process.stdout.write(encodeFrame({type:'ready',protocolVersion:2},2));
 else if(frame.type==='fileOperation')process.stdout.write(encodeFrame(${type === 'writeBeforeOpen'
    ? "{type:'fileWrite',id:frame.id,sequence:0,bytesBase64:'e30='}"
    : type === 'wrongStatement' ? "{type:'fileOpen',id:frame.id,sequence:0,statement:'not_declared',arguments:[]}"
      : "{type:'fileOpen',id:frame.id,sequence:9,statement:'source',arguments:[{kind:'text',value:'one'}]}"},2));
}`;
  const f = await fileFixture(t, source);
  await assert.rejects(f.run(), error => error instanceof PluginDataError && error.code === 'plugin_backend_protocol_invalid');
  assert.equal(f.slot.fileLease, undefined); assert.equal(f.slot.backend?.usable, false);
});
