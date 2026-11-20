import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {inspect} from 'node:util';
import {test} from 'node:test';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ChatGptLease,AuthenticationError} from '../../src/agent/authentication/index.mts';
import {CLIENT_VERSION,MODELS_URL} from '../../src/ai/codex-model-catalog/index.mts';
import {ResponsesTransport,ResponsesReceiptSink} from '../../src/agent/model/responses-transport.mts';
import {HEADER,captureTurnState,applyTurnState} from '../../src/agent/model/responses-turn-state.mts';
import {WatchValue} from '../../src/runtime/watch-value.mts';
import {isSensitiveHeader,setSensitiveHeader} from '../../src/runtime/sensitive-headers.mts';

function leaseFixture(){
  const epoch=new WatchValue<string>(randomUUID());
  const payload=Buffer.from(encodeJsonValue({exp:5000n,'https://api.openai.com/auth':{chatgpt_account_id:'synthetic-account-marker'}})).toString('base64url');
  const lease=ChatGptLease.fromResponse({authMethod:'chatgpt',requiresOpenaiAuth:true,authToken:`fixture.${payload}.synthetic-signature`},epoch,epoch.borrow(),1000000n);
  return {lease,epoch};
}

test('marked native headers retain exact values while ordinary Request inspection is redacted',()=>{
  const request=new Request('http://127.0.0.1/fixture',{headers:{'x-public':'public fixture'}});
  setSensitiveHeader(request.headers,'X-Private','synthetic-private-marker');
  assert.equal(request.headers.get('x-private'),'synthetic-private-marker');
  assert.ok(isSensitiveHeader(request.headers,'X-PRIVATE'));
  assert.equal(isSensitiveHeader(request.headers,'x-public'),false);
  assert.ok(!inspect(request.headers).includes('synthetic-private-marker'));
  assert.ok(!inspect(request).includes('synthetic-private-marker'));
  assert.ok(inspect(request.headers).includes('public fixture'));
  assert.equal(isSensitiveHeader(new Headers({'x-private':'synthetic-private-marker'}),'x-private'),false);
});

test('native credential authorization marks both headers after exact destination and epoch checks',()=>{
  const {lease,epoch}=leaseFixture();
  try {
    for(const url of ['https://chatgpt.com/backend-api/codex/responses','https://chatgpt.com/backend-api/codex/responses/compact']){
      const request=new Request(url,{method:'POST'});lease.authorize(request);
      assert.ok(request.headers.get('authorization')?.endsWith('synthetic-signature'));
      assert.equal(request.headers.get('chatgpt-account-id'),'synthetic-account-marker');
      for(const name of ['authorization','chatgpt-account-id'])assert.ok(isSensitiveHeader(request.headers,name));
      assert.ok(!inspect(request).includes('synthetic-signature'));
      assert.ok(!inspect(request).includes('synthetic-account-marker'));
    }
    const invalid=new Request('https://example.invalid/fixture',{method:'POST'});
    assert.throws(()=>lease.authorize(invalid),error=>error instanceof AuthenticationError&&error.kind==='Destination');
    assert.equal([...invalid.headers].length,0);
    epoch.sendReplace(randomUUID());
    const revoked=new Request('https://chatgpt.com/backend-api/codex/responses',{method:'POST'});
    assert.throws(()=>lease.authorize(revoked),error=>error instanceof AuthenticationError&&error.kind==='Revoked');
    assert.equal([...revoked.headers].length,0);
  }finally{epoch.close();}
});

test('catalog credentials keep their exact versioned GET authorization and diagnostic redaction',()=>{
  const {lease,epoch}=leaseFixture();
  try {
    const url=new URL(MODELS_URL);url.searchParams.set('client_version',CLIENT_VERSION);
    const request=new Request(url);lease.authorizeCatalog(request,CLIENT_VERSION);
    assert.ok(isSensitiveHeader(request.headers,'authorization'));
    assert.ok(isSensitiveHeader(request.headers,'chatgpt-account-id'));
    assert.ok(!inspect(request).includes('synthetic-signature'));
    assert.ok(!inspect(request).includes('synthetic-account-marker'));
    const invalid=new Request(url,{method:'POST'});
    assert.throws(()=>lease.authorizeCatalog(invalid,CLIENT_VERSION),error=>error instanceof AuthenticationError&&error.kind==='Destination');
    assert.equal([...invalid.headers].length,0);
  }finally{epoch.close();}
});

test('turn routing remains bound to its original account and does not appear in diagnostic inspection',async t=>{
  class Sink extends ResponsesReceiptSink {
    async prepareInput():Promise<never>{assert.fail('no sampling in this contract');}
    async preserve():Promise<void>{assert.fail('no sampling in this contract');}
  }
  const model=ResponsesTransport.build({credential_scope_id:randomUUID(),provider_id:'fixture',service_tier:null,timeout:5000n,
    capabilities:{vision:true,tools:true,parallelTools:false,reasoningEfforts:[]}},'http://127.0.0.1:1/responses','Platform',{kind:'Platform',header:'Bearer synthetic'},new Sink());
  t.after(()=>model[Symbol.asyncDispose]());
  const account=randomUUID();captureTurnState(model,new Response(null,{headers:{[HEADER]:'synthetic-routing-marker'}}),account);
  captureTurnState(model,new Response(null,{headers:{[HEADER]:'later-routing-marker'}}),account);
  const request=new Request('http://127.0.0.1:1/responses');applyTurnState(model,request,account);
  assert.equal(request.headers.get(HEADER),'synthetic-routing-marker');
  assert.ok(isSensitiveHeader(request.headers,HEADER));
  assert.ok(!inspect(request).includes('synthetic-routing-marker'));
  assert.ok(!inspect(model).includes('synthetic-routing-marker'));
  const other=new Request('http://127.0.0.1:1/responses');applyTurnState(model,other,randomUUID());
  assert.equal(other.headers.get(HEADER),null);assert.equal(isSensitiveHeader(other.headers,HEADER),false);
});

test('real loopback HTTP receives the exact marked header without serializing diagnostic metadata',async()=>{
  const received=Promise.withResolvers<string|undefined>();
  const server=createServer((request,response)=>{const value=request.headers['x-private'];received.resolve(typeof value==='string'?value:undefined);response.end('ok');});
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  try {
    const address=server.address();assert.ok(address!==null&&typeof address!=='string');
    const request=new Request(`http://127.0.0.1:${address.port}/fixture`);
    setSensitiveHeader(request.headers,'x-private','synthetic-wire-marker');
    const reply=await fetch(request);assert.equal(await reply.text(),'ok');
    assert.equal(await received.promise,'synthetic-wire-marker');
    assert.ok(!inspect(request).includes('synthetic-wire-marker'));
  }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
