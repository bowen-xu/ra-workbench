// Original model/transport_error.rs two Tokio tests. Real loopback server/client
// tests require the same non-sandbox namespace.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type Server,type Socket} from 'node:net';
import {request,response} from '../../../../src/agent/model/transport-error.mts';

async function listen(server:Server):Promise<number> {
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});
  });
  const address=server.address();assert.ok(address&&typeof address!=='string');return address.port;
}
const close=(server:Server)=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
test('distinguishes_connect_and_timeout_without_exposing_request_details',async()=>{
  const released=createServer();const closedPort=await listen(released);await close(released);
  await assert.rejects(fetch(`http://127.0.0.1:${closedPort}/fixture`),(error:unknown)=>request(error).code==='ConnectionFailed');

  const sockets=new Set<Socket>();
  const listener=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
  const port=await listen(listener);
  try {
    await assert.rejects(fetch(`http://127.0.0.1:${port}/fixture`,{signal:AbortSignal.timeout(200)}),
      (error:unknown)=>request(error).code==='TimedOut');
  } finally {
    // Original task.abort drops its accepted socket; no unowned pending listener remains.
    for (const socket of sockets) socket.destroy();
    await close(listener);
  }
});
test('identifies_response_connection_failure',async()=>{
  const listener=createServer(socket=>{
    // The original Rust task drops the whole socket after write_all, not only
    // its write half. Drop this owned peer after the response bytes are flushed.
    socket.end('HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nshort',()=>socket.destroy());
  });
  const port=await listen(listener);
  try {
    const reply=await fetch(`http://127.0.0.1:${port}/fixture`);assert.ok(reply.body);
    const reader=reply.body.getReader();
    for (;;) {
      let result:ReadableStreamReadResult<Uint8Array>;
      try {result=await reader.read();}
      catch (error) {assert.equal(response(error).code,'ResponseReadFailed');break;}
      if (result.done) assert.fail('truncated response must fail');
    }
  } finally {await close(listener);}
});
