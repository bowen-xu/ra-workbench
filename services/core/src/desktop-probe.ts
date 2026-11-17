// Phase-two transport fixture. Domain commands are added with their owning ports.
const parent = process.parentPort;
if (!parent) throw new Error('CORE_PARENT_PORT_MISSING');

const status = {protocolVersion: 1, state: 'ready', processId: process.pid} as const;
parent.on('message', event => {
  const request: unknown = event.data;
  if (!request || typeof request !== 'object' || !('type' in request)) return;
  if (request.type === 'stop') {
    parent.postMessage({type: 'status', status: {...status, state: 'stopping'}});
    process.exit(0);
  }
  if (request.type === 'ping' && 'requestId' in request
    && typeof request.requestId === 'string' && request.requestId.length <= 64) {
    parent.postMessage({type: 'response', requestId: request.requestId, status});
  }
});
parent.postMessage({type: 'status', status});
