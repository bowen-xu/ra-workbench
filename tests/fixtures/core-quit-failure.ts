// Finite transport fixture only. The real Core bootstrap is exercised separately;
// this child verifies main's failure/retry behavior without changing Core owners.
const parent = process.parentPort;
if (parent === undefined) throw new Error('CORE_FIXTURE_PARENT_MISSING');
let quits = 0;
let crash = false;
parent.on('message', event => {
  const value: unknown = event.data;
  if (value === null || typeof value !== 'object' || !('kind' in value)) throw new Error('CORE_FIXTURE_MESSAGE_INVALID');
  if (value.kind === 'initialize') {
    crash = 'options' in value && value.options !== null && typeof value.options === 'object'
      && 'version' in value.options && value.options.version === 'transport-crash';
    parent.postMessage({kind: 'ready', processId: process.pid, commandNames: []}); return;
  }
  if (!('id' in value) || typeof value.id !== 'string') throw new Error('CORE_FIXTURE_REQUEST_ID_MISSING');
  if (value.kind === 'ping') {if (crash) process.exit(17); parent.postMessage({kind: 'pong', id: value.id, processId: process.pid}); return;}
  if (value.kind !== 'confirm-quit') throw new Error('CORE_FIXTURE_COMMAND_INVALID');
  if (++quits === 1) {parent.postMessage({kind: 'quit-failed', id: value.id,
    error: {code: 'DATA_SHUTDOWN_WORKER', message: 'DATA_SHUTDOWN_WORKER: synthetic retained database'}}); return;}
  parent.postMessage({kind: 'stopped'}); process.exit(0);
});
