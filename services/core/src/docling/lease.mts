import WebSocket from 'ws';
import { DoclingError } from './error.mts';
import { PROTOCOL_VERSION, decodeHeartbeatAck, decodeLeaseGranted } from './protocol.mts';
import type { LeaseGranted } from './protocol.mts';

function send(socket: WebSocket, text: string): Promise<void> {
  return new Promise((resolve, reject) => socket.send(text, error => error ? reject(error) : resolve()));
}
export async function openLease(url: string, token: string, clientId: string, expectedInstanceId: string): Promise<readonly [WebSocket, LeaseGranted]> {
  const socket = new WebSocket(url, { headers: { 'X-Api-Key': token }, handshakeTimeout: 5000 });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new DoclingError('Request', '连接 Docling heartbeat 超时')), 5000);
      socket.once('open', () => { clearTimeout(timer); resolve(); });
      socket.once('error', cause => { clearTimeout(timer); reject(new DoclingError('Request', cause.message, { cause })); });
    });
    // Install the receive owner before sending hello, so an immediate grant is retained.
    const granted = receiveLease(socket);
    await send(socket, JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION, clientId }));
    const result = await granted;
    if (result.type !== 'lease' || result.serviceInstanceId !== expectedInstanceId) throw new DoclingError('InvalidResponse', 'Docling heartbeat 返回了不匹配的实例');
    return [socket, result];
  } catch (cause) {
    socket.close();
    if (cause instanceof DoclingError) throw cause;
    throw new DoclingError('Request', String(cause), { cause });
  }
}
function receiveLease(socket: WebSocket): Promise<LeaseGranted> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new DoclingError('Request', '等待 Docling lease 超时')), 5000);
    const message = (data: WebSocket.RawData, isBinary: boolean): void => {
      if (isBinary) return;
      try { finish(null, decodeLeaseGranted(JSON.parse(data.toString()) as unknown)); }
      catch (cause) { finish(new DoclingError('InvalidResponse', String(cause), { cause })); }
    };
    const close = (): void => finish(new DoclingError('Request', 'Docling lease socket 在授予租约前关闭'));
    const error = (cause: Error): void => finish(new DoclingError('Request', cause.message, { cause }));
    function finish(cause: Error | null, result?: LeaseGranted): void {
      clearTimeout(timer); socket.off('message', message); socket.off('close', close); socket.off('error', error);
      if (cause) reject(cause); else if (result) resolve(result);
    }
    socket.on('message', message); socket.once('close', close); socket.once('error', error);
    // ws owns RFC6455 ping -> pong replies, including during this handshake.
  });
}
export function runLeaseLoop(socket: WebSocket, leaseId: string, heartbeatIntervalMs: number, leaseTimeoutMs: number,
  stop: AbortSignal, updateCounts: (clients: number | null, requests: number | null) => void): Promise<string | null> {
  return new Promise(resolve => {
    let lastAck = performance.now(); let finished = false;
    const message = (data: WebSocket.RawData, isBinary: boolean): void => {
      if (isBinary) return;
      try {
        const ack = decodeHeartbeatAck(JSON.parse(data.toString()) as unknown);
        if (ack.type === 'heartbeatAck' && ack.leaseId === leaseId) {
          lastAck = performance.now(); updateCounts(ack.activeClientCount, ack.activeRequestCount);
        }
      } catch { /* Invalid heartbeat payloads never extend the lease deadline. */ }
    };
    const close = (): void => finish('Docling heartbeat 连接已关闭');
    const error = (cause: Error): void => finish(cause.message);
    const stopped = (): void => {
      void send(socket, JSON.stringify({ type: 'release' })).then(() => { socket.close(); finish(null); }, () => { socket.close(); finish(null); });
    };
    const tick = setInterval(() => {
      if (performance.now() - lastAck >= leaseTimeoutMs) { finish('Docling heartbeat 已超时'); return; }
      void send(socket, JSON.stringify({ type: 'heartbeat', leaseId })).catch(cause => finish(String(cause)));
    }, heartbeatIntervalMs);
    function finish(failure: string | null): void {
      if (finished) return; finished = true; clearInterval(tick);
      socket.off('message', message); socket.off('close', close); socket.off('error', error); stop.removeEventListener('abort', stopped);
      if (failure) socket.close(); resolve(failure);
    }
    socket.on('message', message); socket.once('close', close); socket.once('error', error); stop.addEventListener('abort', stopped, { once: true });
    if (stop.aborted) stopped();
  });
}
