// Original identity/protocol/occupied-port cases plus transport compliance, events, and concurrency tests.
import assert from 'node:assert/strict';import {test,type TestContext} from 'node:test';import fs from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';import {createHash,randomUUID} from 'node:crypto';import {createServer,type Server as NetServer,type Socket} from 'node:net';import {EventEmitter} from 'node:events';import {Duplex} from 'node:stream';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../../src/storage/index.mts';
import {ReceiverIdentity,newConnectionToken} from '../../../src/browser-connector/identity.mts';import {bindReceiver,type Shared} from '../../../src/browser-connector/index.mts';import {extensionOrigin,validateHeaders,decodeTitle,sessionId,attachmentMetadata,normalizeMimeType,ping,captureEventKind,API_VERSION,INSTANCE_HEADER,TOKEN_HEADER} from '../../../src/browser-connector/protocol.mts';import {MAX_CONCURRENT_CONNECTIONS,run} from '../../../src/browser-connector/server.mts';
async function directory(t:TestContext){const root=await fs.mkdtemp(path.join(tmpdir(),'receiver-identity-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
test('receiver_scope_survives_reopen_and_preserves_the_legacy_receipt_namespace',async t=>{const root=await directory(t),identity=await ReceiverIdentity.open(root),seed=await fs.readFile(path.join(root,'pairing-code'));assert.equal(identity.id(),createHash('sha256').update(seed).digest('hex'));assert.equal((await ReceiverIdentity.open(root)).id(),identity.id());assert.equal(await identity.withScope(scope=>scope),identity.id());});
test('damaged_identity_is_not_silently_replaced',async t=>{const root=await directory(t);await ReceiverIdentity.open(root);await fs.writeFile(path.join(root,'pairing-code'),'invalid');await assert.rejects(ReceiverIdentity.open(root));});
test('symlinks_and_public_identity_seeds_are_rejected',{skip:process.platform==='win32'},async t=>{const root=await directory(t);await ReceiverIdentity.open(root);const filename=path.join(root,'pairing-code');await fs.chmod(filename,0o644);await assert.rejects(ReceiverIdentity.open(root));await fs.unlink(filename);const target=path.join(root,'other');await fs.writeFile(target,'a'.repeat(64));await fs.symlink(target,filename);await assert.rejects(ReceiverIdentity.open(root));});
test('browser_origin_and_host_are_checked_independently_of_the_secret',()=>{assert.equal(extensionOrigin(`chrome-extension://${'a'.repeat(32)}`),true);for(const value of['null','https://example.org','chrome-extension://abc','chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'])assert.equal(extensionOrigin(value),false);const headers:[string,string][]=[['host','127.0.0.1:23121']];assert.throws(()=>validateHeaders(headers,'127.0.0.1:23121'),cause=>cause===412);headers.push(['x-research-assistant-connector-api-version','2']);assert.doesNotThrow(()=>validateHeaders(headers,'127.0.0.1:23121'));assert.throws(()=>validateHeaders(headers,'127.0.0.1:23120'),cause=>cause===400);headers.push(['origin','https://example.org']);assert.throws(()=>validateHeaders(headers,'127.0.0.1:23121'),cause=>cause===403);});
test('attachment_title_encoding_and_session_parameter_have_strict_boundaries',()=>{assert.equal(decodeTitle('=?UTF-8?Q?=E8=AE=BA=E6=96=87_PDF?='),'论文 PDF');assert.throws(()=>decodeTitle('=?UTF-8?Q?=GG?='));assert.throws(()=>decodeTitle('=?UTF-8?Q?=FF?='));assert.equal(sessionId('sessionID=one%20two'),'one two');for(const value of['sessionID=a&sessionID=b','url=https://example.org','sessionID='])assert.throws(()=>sessionId(value));});
test('occupied_port_reports_any_other_software_without_contacting_or_displacing_it',async()=>{let accepted=0;const other=createServer(socket=>{accepted++;socket.destroy();});await new Promise<void>((resolve,reject)=>{other.once('error',reject);other.listen({host:'127.0.0.1',port:0},resolve);});try{const address=other.address();assert.ok(address!==null&&typeof address!=='string');const port=address.port;await assert.rejects(bindReceiver(port),cause=>cause instanceof Error&&cause.message.includes('其他软件')&&cause.message.includes(String(port)));const connections=await new Promise<number>((resolve,reject)=>other.getConnections((error,count)=>error?reject(error):resolve(count)));assert.equal(connections,0);assert.equal(accepted,0);}finally{await new Promise<void>((resolve,reject)=>other.close(error=>error?reject(error):resolve()));}});

test('rfc2047_title_decoding_supports_case_insensitive_q_and_b_encodings_and_rejects_malformed_inputs',()=>{
  const base64Utf8=Buffer.from('论文 PDF','utf8').toString('base64');
  assert.equal(decodeTitle('Plain Document.pdf'),'Plain Document.pdf');
  assert.equal(decodeTitle('=?utf-8?q?=e8=ae=ba=e6=96=87_PDF?='),'论文 PDF');
  assert.equal(decodeTitle('=?UTF-8?Q?=E8=AE=BA=E6=96=87_PDF?='),'论文 PDF');
  assert.equal(decodeTitle(`=?utf-8?b?${base64Utf8}?=`),'论文 PDF');
  assert.equal(decodeTitle(`=?UTF-8?B?${base64Utf8}?=`),'论文 PDF');
  const part1=Buffer.from('论文','utf8').toString('base64');
  assert.equal(decodeTitle(`=?utf-8?b?${part1}?= =?UTF-8?q?_PDF?=`),'论文 PDF');
  for(const invalid of[
    '=?UTF-8?B?not-base64?=',
    '=?utf-8?b?/w==?=',
    '=?UTF-8?X?abc?=',
    '=?ISO-8859-1?Q?abc?=',
    '=?utf-8?q?unterminated',
    '=?utf-8?q?ok?=trailing',
    '=?utf-8?q?ok?= ',
  ]){
    assert.throws(()=>decodeTitle(invalid),cause=>cause===400,`expected 400 for ${invalid}`);
  }
});

test('attachment_metadata_strips_mime_parameters_before_comparison',()=>{
  assert.equal(normalizeMimeType('application/pdf; charset=binary'),'application/pdf');
  assert.equal(normalizeMimeType(' APPLICATION/PDF ; name="sample.pdf" '),'application/pdf');
  const base64Title=Buffer.from('测试附件.pdf','utf8').toString('base64');
  const metadata=attachmentMetadata([
    ['content-type','Application/PDF; charset=binary'],
    ['x-metadata',JSON.stringify({
      id:'att-1',
      parentItemID:'item-1',
      contentType:'application/pdf; charset=binary',
      title:`=?utf-8?b?${base64Title}?=`,
    })],
  ]) as Record<string,unknown>;
  assert.equal(metadata.title,'测试附件.pdf');
  assert.equal(metadata.contentType,'application/pdf; charset=binary');
  assert.throws(()=>attachmentMetadata([
    ['content-type','text/html; charset=utf-8'],
    ['x-metadata',JSON.stringify({contentType:'application/pdf'})],
  ]),cause=>cause===415);
  assert.throws(()=>attachmentMetadata([
    ['content-type','application/pdf; charset=binary'],
    ['x-metadata',JSON.stringify({contentType:'application/octet-stream; charset=binary'})],
  ]),cause=>cause===415);
});

test('ping_merges_plugin_capabilities_without_allowing_identity_override',async t=>{
  const identity=await ReceiverIdentity.open(await directory(t));
  const shared:Shared={
    store:{} as AppStore,
    capture:()=>null,
    identity,
    environment:'development',
    instanceId:randomUUID().replaceAll('-',''),
    connectionToken:newConnectionToken(),
    active:true,
    host:'127.0.0.1:23121',
    app:null,
    version:'0.8.10',
  };
  const merged=ping(shared,{
    application:'spoofed',
    instanceId:'0'.repeat(32),
    connectionToken:'0'.repeat(64),
    prefs:{
      supportsTagsAutocomplete:true,
      canUserAddNote:true,
      downloadAssociatedFiles:false,
      ignoredPref:true,
    },
    capabilities:{
      openAccessResolver:true,
      documentRecognition:true,
      snapshots:'not-a-boolean',
    },
  }) as Record<string,unknown>;
  assert.equal(merged.application,'research-assistant');
  assert.equal(merged.instanceId,shared.instanceId);
  assert.equal(merged.connectionToken,shared.connectionToken);
  assert.deepEqual(merged.prefs,{
    downloadAssociatedFiles:false,
    automaticSnapshots:false,
    reportActiveURL:false,
    supportsTagsAutocomplete:true,
    canUserAddNote:true,
  });
  assert.deepEqual(merged.capabilities,{
    pdf:true,
    snapshots:false,
    openAccessResolver:true,
    documentRecognition:true,
  });
  assert.equal(captureEventKind('saveItems'),'item');
  assert.equal(captureEventKind('saveSnapshot'),'item');
  assert.equal(captureEventKind('saveAttachment'),'attachment');
  assert.equal(captureEventKind('saveStandaloneAttachment'),'attachment');
  assert.equal(captureEventKind('saveAttachmentFromResolver'),'attachment');
  assert.equal(captureEventKind('updateSession'),'tags');
  assert.equal(captureEventKind('getSelectedCollection'),null);
});

class InMemorySocket extends Duplex {
  readonly remoteAddress: string;
  readonly chunks: Buffer[] = [];
  constructor(remoteAddress = '127.0.0.1') {
    super({allowHalfOpen: false});
    this.remoteAddress = remoteAddress;
  }
  override _read(): void {}
  override _write(chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, encoding) : Buffer.from(chunk));
    callback();
  }
  override _final(callback: (error?: Error | null) => void): void {
    callback();
    this.destroy();
  }
  setTimeout() { return this; }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  ref() { return this; }
  unref() { return this; }
}

interface ParsedHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  json(): unknown;
}

function decodeChunked(raw: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const lineEnd = raw.indexOf('\r\n', offset);
    assert.ok(lineEnd >= offset, 'malformed chunked response');
    const size = Number.parseInt(raw.subarray(offset, lineEnd).toString('ascii').split(';')[0]!.trim(), 16);
    offset = lineEnd + 2;
    if (size === 0) break;
    parts.push(raw.subarray(offset, offset + size));
    offset += size + 2;
  }
  return Buffer.concat(parts);
}

function parseHttpResponse(raw: Buffer): ParsedHttpResponse {
  const split = raw.indexOf('\r\n\r\n');
  assert.ok(split > 0, `expected HTTP response headers, got ${raw.length} bytes`);
  const head = raw.subarray(0, split).toString('utf8').split('\r\n');
  const statusMatch = /^HTTP\/1\.1 (\d{3})/u.exec(head[0] ?? '');
  assert.ok(statusMatch !== null, `unexpected status line: ${head[0]}`);
  const headers: Record<string, string> = {};
  for (const line of head.slice(1)) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  const rawBody = raw.subarray(split + 4);
  const body = headers['transfer-encoding']?.toLowerCase().includes('chunked') ? decodeChunked(rawBody) : rawBody;
  return {
    status: Number.parseInt(statusMatch[1]!, 10),
    headers,
    body,
    json: () => JSON.parse(body.toString('utf8')) as unknown,
  };
}

async function startTestServer(t:TestContext,capture:Shared['capture']){
  const identity=await ReceiverIdentity.open(await directory(t));
  const listener=new EventEmitter() as EventEmitter & {close(): void};
  listener.close=()=>{};
  const host='127.0.0.1:23121';
  const events:{event:string;payload:JsonValue}[]=[];
  const shared:Shared={
    store:{} as AppStore,
    capture,
    identity,
    environment:'development',
    instanceId:randomUUID().replaceAll('-',''),
    connectionToken:newConnectionToken(),
    active:true,
    host,
    app:{
      identifier:'com.research.assistant.dev',
      emit(event,payload){events.push({event,payload});},
    },
    version:'0.8.10',
  };
  let stop!:()=>void;
  const stopped=new Promise<void>(resolve=>{stop=resolve;});
  const serverTask=run(listener as unknown as NetServer,shared,stopped);
  t.after(async()=>{
    shared.active=false;
    stop();
    await serverTask;
  });

  function sendRaw(
    method: string,
    target: string,
    headers: Record<string, string>,
    body?: Buffer | string,
  ): Promise<ParsedHttpResponse> {
    const socket = new InMemorySocket('127.0.0.1');
    const bodyBuf = body === undefined ? Buffer.alloc(0) : (typeof body === 'string' ? Buffer.from(body, 'utf8') : body);
    const allHeaders: Record<string, string> = {
      host,
      ...headers,
      ...(bodyBuf.length > 0 ? {'content-length': String(bodyBuf.length)} : {}),
    };
    const headerLines = Object.entries(allHeaders).map(([k, v]) => `${k}: ${v}`).join('\r\n');
    const rawRequest = Buffer.concat([
      Buffer.from(`${method} ${target} HTTP/1.1\r\n${headerLines}\r\n\r\n`, 'utf8'),
      bodyBuf,
    ]);
    return new Promise<ParsedHttpResponse>((resolve, reject) => {
      socket.once('close', () => {
        const raw = Buffer.concat(socket.chunks);
        if (raw.length === 0) {
          reject(new Error('CONNECTION_DROPPED'));
          return;
        }
        try {
          resolve(parseHttpResponse(raw));
        } catch (err) {
          reject(err);
        }
      });
      listener.emit('connection', socket as unknown as Socket);
      if (!socket.destroyed) {
        socket.push(rawRequest);
      }
    });
  }

  return {sendRaw,shared,events};
}

test('http_server_forwards_new_routes_merges_ping_and_emits_ui_refresh_events',async t=>{
  const received:{route:string;payload:JsonValue;sessionId:string|null;metadata:JsonValue|null;bytesLength:number}[]=[];
  const {sendRaw,shared,events}=await startTestServer(t,(_store,_scope,req)=>{
    received.push({route:req.route,payload:req.payload,sessionId:req.sessionId,metadata:req.metadata,bytesLength:req.bytes.length});
    switch(req.route){
      case 'ping':
        return {
          prefs:{supportsTagsAutocomplete:true,canUserAddNote:true},
          capabilities:{openAccessResolver:true,documentRecognition:true},
        };
      case 'getSelectedCollection':
        return {
          id:'L1',
          name:'Workspace Root',
          libraryEditable:true,
          filesEditable:true,
          targets:[{id:'L1',name:'Workspace Root',level:0,filesEditable:true},{id:'project:p1',name:'Project Alpha',level:1,filesEditable:true}],
          tags:{ml:{type:0}},
        };
      case 'getClientHostnames':
        return ['example.edu'];
      case 'hasAttachmentResolvers':
        return true;
      case 'saveAttachmentFromResolver':
        return 'Open Access Full Text.pdf';
      case 'updateSession':
        return {sessionID:'sess-1',updated:true};
      case 'getRecognizedItem':
        return {title:'Recognized Entry',itemType:'journalArticle'};
      case 'saveAttachment':
        return {id:'att-1',attachmentID:'stored-1'};
      default:
        return {ok:true};
    }
  });

  const baseHeaders={
    'x-research-assistant-connector-api-version':API_VERSION,
  };
  const pingRes=await sendRaw('GET','/connector/ping',baseHeaders);
  assert.equal(pingRes.status,200);
  const pingBody=pingRes.json() as Record<string,any>;
  assert.equal(pingBody.prefs.supportsTagsAutocomplete,true);
  assert.equal(pingBody.prefs.canUserAddNote,true);
  assert.equal(pingBody.capabilities.openAccessResolver,true);
  assert.equal(pingBody.capabilities.documentRecognition,true);

  const authHeaders={
    ...baseHeaders,
    [INSTANCE_HEADER]:shared.instanceId,
    [TOKEN_HEADER]:shared.connectionToken,
    'content-type':'application/json',
  };

  const selectedRes=await sendRaw('POST','/connector/getSelectedCollection',authHeaders,JSON.stringify({switchToReadableLibrary:true}));
  assert.equal(selectedRes.status,200);
  const selectedBody=selectedRes.json() as Record<string,any>;
  assert.equal(selectedBody.targets.length,2);
  assert.deepEqual(selectedBody.tags,{ml:{type:0}});

  const hostnamesRes=await sendRaw('GET','/connector/getClientHostnames',authHeaders);
  assert.equal(hostnamesRes.status,200);
  assert.deepEqual(hostnamesRes.json(),['example.edu']);

  const resolversGetRes=await sendRaw('GET','/connector/hasAttachmentResolvers',authHeaders);
  assert.equal(resolversGetRes.status,200);
  assert.equal(resolversGetRes.json(),true);

  const resolversPostRes=await sendRaw('POST','/connector/hasAttachmentResolvers',authHeaders,JSON.stringify({sessionID:'sess-1',itemID:'item-1'}));
  assert.equal(resolversPostRes.status,200);
  assert.equal(resolversPostRes.json(),true);

  const recognizedRes=await sendRaw('POST','/connector/getRecognizedItem',authHeaders,JSON.stringify({sessionID:'sess-1'}));
  assert.equal(recognizedRes.status,200);
  assert.deepEqual(recognizedRes.json(),{title:'Recognized Entry',itemType:'journalArticle'});

  assert.equal(events.length,0);

  const resolverSaveRes=await sendRaw('POST','/connector/saveAttachmentFromResolver',authHeaders,JSON.stringify({sessionID:'sess-1',itemID:'item-1'}));
  assert.equal(resolverSaveRes.status,200);
  assert.equal(resolverSaveRes.json(),'Open Access Full Text.pdf');

  const updateRes=await sendRaw('POST','/connector/updateSession',authHeaders,JSON.stringify({sessionID:'sess-1',target:'project:p1',tags:['ai']}));
  assert.equal(updateRes.status,200);
  assert.deepEqual(updateRes.json(),{sessionID:'sess-1',updated:true});

  const encodedTitle=`=?utf-8?q?=e6=b5=8b=e8=af=95_PDF?=`;
  const attachRes=await sendRaw(
    'POST',
    '/connector/saveAttachment?sessionID=sess-1',
    {
      ...baseHeaders,
      [INSTANCE_HEADER]:shared.instanceId,
      [TOKEN_HEADER]:shared.connectionToken,
      'content-type':'application/pdf; charset=binary',
      'x-metadata':JSON.stringify({id:'att-1',parentItemID:'item-1',contentType:'application/pdf; charset=binary',title:encodedTitle}),
    },
    Buffer.from('%PDF-1.7\n'),
  );
  assert.equal(attachRes.status,201);
  const attachReq=received.find(entry=>entry.route==='saveAttachment');
  assert.ok(attachReq);
  assert.equal((attachReq.metadata as Record<string,unknown>).title,'测试 PDF');
  assert.equal(attachReq.bytesLength,9);

  assert.deepEqual(events,[
    {event:'research-assistant:browser-capture',payload:{kind:'attachment'}},
    {event:'research-assistant:browser-capture',payload:{kind:'tags'}},
    {event:'research-assistant:browser-capture',payload:{kind:'attachment'}},
  ]);
});

test('http_server_falls_back_gracefully_when_plugin_rejects_ping',async t=>{
  const {sendRaw}=await startTestServer(t,(_store,_scope,req)=>{
    if(req.route==='ping')throw {status:()=>501,response:()=>({error:'unsupported',message:'unsupported'})};
    return null;
  });
  const res=await sendRaw('GET','/connector/ping',{'x-research-assistant-connector-api-version':API_VERSION});
  assert.equal(res.status,200);
  const body=res.json() as Record<string,any>;
  assert.equal(body.application,'research-assistant');
  assert.equal(body.prefs.supportsTagsAutocomplete,false);
  assert.equal(body.capabilities.documentRecognition,false);
});

test('http_server_allows_up_to_16_concurrent_connections_without_dropping_sockets',async t=>{
  assert.equal(MAX_CONCURRENT_CONNECTIONS,16);
  let activeCount=0;
  let peakCount=0;
  let releaseBarrier!:()=>void;
  const barrier=new Promise<void>(resolve=>{releaseBarrier=resolve;});
  let allEntered!:()=>void;
  const entered=new Promise<void>(resolve=>{allEntered=resolve;});
  const targetConcurrency=16;

  const {sendRaw,shared}=await startTestServer(t,async(_store,_scope,req)=>{
    if(req.route!=='saveAttachmentFromResolver')return {ok:true};
    activeCount++;
    if(activeCount>peakCount)peakCount=activeCount;
    if(activeCount===targetConcurrency)allEntered();
    await barrier;
    activeCount--;
    return {ok:true};
  });

  const authHeaders={
    'x-research-assistant-connector-api-version':API_VERSION,
    [INSTANCE_HEADER]:shared.instanceId,
    [TOKEN_HEADER]:shared.connectionToken,
    'content-type':'application/json',
  };

  const inflight=Array.from({length:targetConcurrency},(_,index)=>sendRaw(
    'POST',
    '/connector/saveAttachmentFromResolver',
    authHeaders,
    JSON.stringify({sessionID:`sess-${index}`,itemID:`item-${index}`}),
  ));

  await entered;
  assert.equal(peakCount,targetConcurrency);

  // A 17th concurrent request while all 16 permits are held is dropped by the cap.
  await assert.rejects(
    sendRaw('GET','/connector/ping',{'x-research-assistant-connector-api-version':API_VERSION}),
    /CONNECTION_DROPPED/u,
  );

  releaseBarrier();
  const responses=await Promise.all(inflight);
  for(const response of responses){
    assert.equal(response.status,200);
    assert.deepEqual(response.json(),{ok:true});
  }

  // After slots are released, subsequent requests succeed cleanly.
  const followUp=await sendRaw('GET','/connector/ping',{'x-research-assistant-connector-api-version':API_VERSION});
  assert.equal(followUp.status,200);
});
