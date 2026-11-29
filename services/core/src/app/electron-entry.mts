import {main} from './entry.mts';
import {ElectronCorePlatform} from './electron-platform.mts';
import {decodeInitialization, failure, identifier, record} from './electron-protocol.mts';

if (process.env.RESEARCH_ASSISTANT_STARTUP_TIMINGS === '1') console.error(`[core-startup] entry-modules-loaded ${performance.now().toFixed(1)}ms`);

const parent = process.parentPort;
if (parent === undefined) throw new Error('CORE_PARENT_PORT_MISSING');
let platform: ElectronCorePlatform | undefined;
parent.on('message', event => {
  const value: unknown = event.data;
  if (record(value) && value.kind === 'initialize') {
    if (platform !== undefined) {parent.postMessage({kind: 'port-failed', error: failure(new Error('CORE_ALREADY_INITIALIZED'))}); return;}
    const start = async () => {
      {await using owner = new ElectronCorePlatform(parent, decodeInitialization(value.options)); platform = owner;
        await main(owner);}
      parent.postMessage({kind: 'stopped'});
      process.exit(0);
    };
    void start().catch(cause => {parent.postMessage({kind: 'startup-failed', error: failure(cause)}); process.exit(1);});
    return;
  }
  if (platform === undefined) {parent.postMessage({kind: 'port-failed', error: failure(new Error('CORE_INITIALIZATION_REQUIRED'))}); return;}
  void platform.receive(value).catch(cause => parent.postMessage(record(value) && identifier(value.id)
    ? {kind: 'request-failed', id: value.id, error: failure(cause)} : {kind: 'port-failed', error: failure(cause)}));
});
