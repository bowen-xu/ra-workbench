import {main} from './app/entry.mts';
import {ElectronCorePlatform} from './app/electron-platform.mts';
import {decodeInitialization, failure, record} from './app/electron-protocol.mts';

const parent = process.parentPort;
if (parent === undefined) throw new Error('CORE_PARENT_PORT_MISSING');
let platform: ElectronCorePlatform | undefined;
parent.on('message', event => {
  const value: unknown = event.data;
  if (record(value) && value.kind === 'initialize' && platform === undefined) {
    try {
      platform = new ElectronCorePlatform(parent, decodeInitialization(value.options));
      void main(platform).then(() => {
        parent.postMessage({kind: 'stopped'});
        process.exit(0);
      }, cause => {
        parent.postMessage({kind: 'startup-failed', error: failure(cause)});
        process.exit(1);
      });
    } catch (cause) {parent.postMessage({kind: 'startup-failed', error: failure(cause)}); process.exit(1);}
    return;
  }
  if (platform === undefined) {parent.postMessage({kind: 'startup-failed', error: failure(new Error('CORE_INITIALIZATION_REQUIRED'))}); return;}
  void platform.receive(value).catch(cause => parent.postMessage({kind: 'port-failed', error: failure(cause)}));
});
