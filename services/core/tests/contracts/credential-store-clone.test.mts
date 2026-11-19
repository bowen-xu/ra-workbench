import assert from 'node:assert/strict';
import {test as runTest,type TestFn,type TestContext} from 'node:test';
import {mkdir,mkdtemp,rm,writeFile,readFile,readdir,stat} from 'node:fs/promises';
import path from 'node:path';
import {JsonCredentialStore,ProviderSecret,CredentialSummarySerde} from '../../src/ai/credential.mts';
import {AiError} from '../../src/ai/error.mts';
import {AsyncMutex} from '../../src/storage/synchronization.mts';
function test(name:string,action:TestFn){return runTest(name,{timeout:10000},action);}
async function fixture(t:TestContext){const parent=path.resolve('.tmp/tests/credential-store-clone');await mkdir(parent,{recursive:true});const directory=await mkdtemp(path.join(parent,'case-'));t.after(()=>rm(directory,{recursive:true,force:true}));const filename=path.join(directory,'synthetic.json');return {directory,filename,store:JsonCredentialStore.fromPath(filename)};}

test('clone is a distinct original handle with the same file and current credential observations',async t=>{
 const f=await fixture(t),copy=f.store.clone(),nested=copy.clone();assert.notEqual(copy,f.store);assert.notEqual(nested,copy);assert.equal((await copy.summary('deepseek')).configured,false);await f.store.set('deepseek','synthetic-first-value');assert.equal((await copy.resolve('deepseek')).expose(),'synthetic-first-value');await nested.set('deepseek','synthetic-next-value');assert.equal((await f.store.resolve('deepseek')).expose(),'synthetic-next-value');await copy.delete('deepseek');assert.equal((await nested.summary('deepseek')).configured,false);assert.equal((await f.store.summary('deepseek')).configured,false);
});

test('clone shares the actual operation mutex through physical concurrent read-modify-write publication',async t=>{
 const f=await fixture(t),copy=f.store.clone(),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),acquire=AsyncMutex.prototype.acquire;let acquisitions=0;
 t.mock.method(AsyncMutex.prototype,'acquire',async function(this:AsyncMutex<unknown>){const lease=await acquire.call(this);acquisitions++;if(acquisitions===1){entered.resolve();await release.promise;}return lease;});
 const first=f.store.set('deepseek','synthetic-first-value');await entered.promise;let complete=false;const second=copy.set('qwen','synthetic-second-value').then(value=>{complete=true;return value;});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(acquisitions,1);assert.equal(complete,false);release.resolve();await Promise.all([first,second]);assert.equal((await f.store.summary('deepseek')).configured,true);assert.equal((await copy.summary('qwen')).configured,true);assert.deepEqual(await readdir(f.directory),['synthetic.json']);if(process.platform!=='win32')assert.equal((await stat(f.filename)).mode&0o777,0o600);
});

test('all clone generations retain the same lock when provider and independent MCP namespaces are updated together',async t=>{
 const f=await fixture(t),copies=Array.from({length:16},()=>f.store.clone().clone()),at=(index:number)=>{const value=copies[index];assert.ok(value);return value;};await Promise.all(copies.map((store,index)=>store.setMcp('mcp:synthetic-'+index,'synthetic-value-'+index)));for(let index=0;index<copies.length;index++)assert.equal((await f.store.resolveMcp('mcp:synthetic-'+index)).expose(),'synthetic-value-'+index);await f.store.set('qwen-embedding','synthetic-embedding-value');assert.equal((await at(0).resolve('qwen')).expose(),'synthetic-embedding-value');await at(1).set('qwen','synthetic-qwen-value');assert.equal((await f.store.resolve('qwen-embedding')).expose(),'synthetic-qwen-value');await at(2).delete('qwen');await assert.rejects(f.store.resolve('qwen-embedding'),error=>error instanceof AiError&&error.kind==='CredentialMissing');assert.equal((await at(3).resolveMcp('mcp:synthetic-0')).expose(),'synthetic-value-0');
});

test('clone retains the original explicit legacy read policy without rewriting the shared file',async t=>{
 const f=await fixture(t),bytes=Buffer.from('{"DeepSeek":{"api-key":"synthetic-legacy-value"}}');await writeFile(f.filename,bytes,{mode:0o600});const legacy=JsonCredentialStore.fromExplicitDevelopmentPath(f.filename).clone().clone();assert.equal((await legacy.summary('deepseek')).configured,true);assert.equal((await legacy.resolve('deepseek')).expose(),'synthetic-legacy-value');await assert.rejects(legacy.set('deepseek','synthetic-replacement'),error=>error instanceof AiError&&error.kind==='CredentialInvalid');await assert.rejects(f.store.clone().summary('deepseek'),error=>error instanceof AiError&&error.kind==='CredentialInvalid');assert.deepEqual(await readFile(f.filename),bytes);
});

test('clone preserves masked summaries and nonserializable secret wrappers',async t=>{
 const f=await fixture(t),copy=f.store.clone(),summary=await copy.set('deepseek','synthetic-value-中文🧪abcd');assert.equal(summary.maskedValue,'••••abcd');assert.equal(new TextDecoder().decode(CredentialSummarySerde.encode(summary)).includes('synthetic-value-'),false);const secret=await f.store.resolve('deepseek');assert.ok(secret instanceof ProviderSecret);assert.throws(()=>JSON.stringify(secret),/not serializable/u);assert.throws(()=>copy.set('deepseek','tiny'),error=>error instanceof AiError&&error.kind==='InvalidInput');assert.equal((await f.store.resolve('deepseek')).expose(),'synthetic-value-中文🧪abcd');
});
