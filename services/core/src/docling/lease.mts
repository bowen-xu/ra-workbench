import WebSocket from 'ws';
import { DoclingError } from './error.mts';
import { PROTOCOL_VERSION, LeaseHeartbeatAckSerde, LeaseGrantedSerde } from './protocol.mts';
import type { LeaseGranted } from './protocol.mts';

function send(socket: WebSocket, text: string): Promise<void> {
  return new Promise((resolve, reject) => socket.send(text, (error?: Error) => error ? reject(error) : resolve()));
}
function messageBytes(data: WebSocket.RawData): Uint8Array {
  if (Buffer.isBuffer(data)) return data;
  return data instanceof ArrayBuffer ? new Uint8Array(data) : Buffer.concat(data);
}
export async function openLease(url: string, token: string, clientId: string, expectedInstanceId: string): Promise<readonly [WebSocket, LeaseGranted]> {
  const socket = new WebSocket(url, { headers: { 'X-Api-Key': token }, handshakeTimeout: 5000 });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new DoclingError('Request', '连接 Docling heartbeat 超时')), 5000);
      socket.once('open', () => { clearTimeout(timer); resolve(); });
      socket.once('error', (cause: Error) => { clearTimeout(timer); reject(new DoclingError('Request', cause.message, { cause })); });
    });
    // Install the receive owner before sending hello, so an immediate grant is retained.
    const granted = receiveLease(socket);
    // A close/error can settle the receive before the send callback. Keep that
    // owned rejection observed even when sending hello fails first.
    void granted.catch(() => undefined);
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
      try { finish(null, LeaseGrantedSerde.decode(messageBytes(data))); }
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
export function runLeaseLoop(socket: WebSocket, leaseId: string, heartbeatIntervalMs: bigint, leaseTimeoutMs: bigint,
  stop: AbortSignal, updateCounts: (clients: number | null, requests: number | null) => void): Promise<string | null> {
  return new Promise(resolve => {
    const nanosecondsPerMillisecond = 1_000_000n, maxTimerMs = 2_147_483_647n;
    const interval = heartbeatIntervalMs * nanosecondsPerMillisecond;
    if (interval === 0n) throw new RangeError('heartbeat interval must be non-zero');
    let lastAck = process.hrtime.bigint(), nextHeartbeat = lastAck + interval, finished = false, releasing = false;
    let timer: ReturnType<typeof setTimeout>;
    const message = (data: WebSocket.RawData, isBinary: boolean): void => {
      if (isBinary) return;
      try {
        const ack = LeaseHeartbeatAckSerde.decode(messageBytes(data));
        if (ack.type === 'heartbeatAck' && ack.leaseId === leaseId) {
          lastAck = process.hrtime.bigint(); updateCounts(ack.activeClientCount, ack.activeRequestCount);
        }
      } catch { /* Invalid heartbeat payloads never extend the lease deadline. */ }
    };
    const close = (): void => finish('Docling heartbeat 连接已关闭');
    const error = (cause: Error): void => finish(cause.message);
    const stopped = (): void => {
      if (finished || releasing) return;
      releasing = true; clearTimeout(timer);
      void send(socket, JSON.stringify({ type: 'release' })).then(() => { socket.close(); finish(null); }, () => { socket.close(); finish(null); });
    };
    const arm = (): void => {
      if (finished || releasing) return;
      const remaining = nextHeartbeat - process.hrtime.bigint();
      const milliseconds = remaining <= 0n ? 0n : (remaining + nanosecondsPerMillisecond - 1n) / nanosecondsPerMillisecond;
      // Node clamps oversized timers to 1 ms. Keep the original u64 deadline and wake only in bounded segments.
      timer = setTimeout(() => { void tick(); }, Number(milliseconds > maxTimerMs ? maxTimerMs : milliseconds));
    };
    const tick = async (): Promise<void> => {
      if (finished || releasing) return;
      const now = process.hrtime.bigint();
      if (now < nextHeartbeat) { arm(); return; }
      if (now - lastAck >= leaseTimeoutMs * nanosecondsPerMillisecond) { finish('Docling heartbeat 已超时'); return; }
      try { await send(socket, JSON.stringify({ type: 'heartbeat', leaseId })); }
      catch (cause) { finish(String(cause)); return; }
      // interval_at retains its original cadence and catches up after a delayed send.
      nextHeartbeat += interval; arm();
    };
    function finish(failure: string | null): void {
      if (finished) return; finished = true; clearTimeout(timer);
      socket.off('message', message); socket.off('close', close); socket.off('error', error); stop.removeEventListener('abort', stopped);
      if (failure) socket.close(); resolve(failure);
    }
    socket.on('message', message); socket.once('close', close); socket.once('error', error); stop.addEventListener('abort', stopped, { once: true });
    arm(); if (stop.aborted) stopped();
  });
}
