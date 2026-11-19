import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {CatalogInput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {CitationSearchHit} from '@research-assistant/workbench-backend-sdk/catalog/bibliography';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Reader} from '../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {WritingError} from '../../src/agent/writing-error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {fixture,libraryKey,item} from './bibliography-library-gateway-fixture.mts';

const hit:CitationSearchHit={literatureItemId:item.id,title:item.title,issuedYear:item.issuedYear,containerTitle:item.containerTitle,importedKey:item.bibtexKey,firstAuthor:'',hasPdf:false,hasEvidence:false,citationKey:'bound'};
const {trashedAt:omitted,...wireItem}=item;assert.equal(omitted,null);
const keys=JSON.stringify([{literature_item_id:item.id,bound_key:'bound',first_imported_key:'original',imported_keys_search_text:'earlier'}]);
function nativeError(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);return true;}

test('Resources.load validates all fifteen original public SQL resources and package ownership',async t=>{
  const f=await fixture(t);assert.equal(f.resources.key,libraryKey);assert.equal(f.loaded.filter(path=>path!=='manifest.json').length,15);assert.equal(f.loaded.filter(path=>path==='manifest.json').length,15);
  f.setTamper('data/catalog-bibliography-match-title.v1.sql');await assert.rejects(f.load(),error=>{assert.ok(error instanceof RuntimePluginError);assert.equal(error.code,'runtime_plugin_data_digest_mismatch');assert.equal(error.packageKey,libraryKey);return true;});
});

for(const query of ['doi','title','titleFallback'] as const)test('candidate '+query+' uses bound arguments and excludes hidden literature',async t=>{
  const f=await fixture(t);await f.db.exec("insert into bibliographic_items(id,title,archived_at)values('archived','Original title','time');insert into bibliographic_items(id,title,trashed_at)values('trashed','Original title','time');insert into identifiers values('archived','doi','10.1234/example','');insert into identifiers values('trashed','doi','10.1234/example','')");
  assert.deepEqual(await f.resources.candidates(f.db,query,query==='doi'?item.doi:'  original TITLE '),['paper']);assert.deepEqual(await f.resources.candidates(f.db,query,"' OR 1=1 --"),[]);
});

test('imported key and existence retain absent, whitespace and hidden-item rules',async t=>{
  const f=await fixture(t);assert.equal(await f.runtime.read(db=>f.runtime.importedKey(db,'paper')),'imported');assert.equal(await f.runtime.read(db=>f.runtime.activeLibrarySource(db,'paper')),true);await f.db.run('update bibliographic_items set bibtex_key=?1',[' \t ']);assert.equal(await f.runtime.read(db=>f.runtime.importedKey(db,'paper')),'\t');await f.db.run('update bibliographic_items set bibtex_key=?1',['   ']);assert.equal(await f.runtime.read(db=>f.runtime.importedKey(db,'paper')),null);assert.equal(await f.resources.importedKey(f.db,'missing'),null);await f.db.exec("update bibliographic_items set trashed_at='time'");assert.equal(await f.runtime.read(db=>f.runtime.activeLibrarySource(db,'paper')),false);assert.equal(await f.resources.importedKey(f.db,'paper'),null);assert.equal(f.held,0);
});

test('citation search retains optional integer/year and key codecs and project scope',async t=>{
  const f=await fixture(t);const all=await f.resources.search(f.db,keys,false,'project','%bound%');assert.deepEqual(all.rows,[[{kind:'text',value:'paper'},{kind:'text',value:item.title},{kind:'integer',value:2024n},{kind:'text',value:'Journal'},{kind:'text',value:'imported'},{kind:'text',value:''},{kind:'integer',value:0n},{kind:'integer',value:0n},{kind:'text',value:'bound'}]]);assert.deepEqual((await f.resources.search(f.db,keys,true,'project','%%')).rows,[]);await f.db.exec("insert into project_items values('project','paper','time');update bibliographic_items set issued_year=null");const scoped=await f.resources.search(f.db,'[]',true,'project','%%');assert.deepEqual(scoped.rows[0]?.[2],{kind:'null',value:null});assert.deepEqual(scoped.rows[0]?.[8],{kind:'null',value:null});
});

test('runtime search uses public prepare/project phases and releases SQL before every library decision',async t=>{
  const f=await fixture(t);f.setCall(input=>{assert.equal(input.kind,'bibliographySearch');if(input.kind!=='bibliographySearch')throw new Error('unexpected');if(input.input.phase==='prepare'){assert.equal(input.input.query,'bound');return {kind:'bibliographySearch',decision:{kind:'needle',needle:'%bound%'}};}assert.equal(input.input.rows.rows[0]?.[8]?.value,'bound');return {kind:'bibliographySearch',decision:{kind:'hits',hits:[hit]}};});
  assert.deepEqual(await f.runtime.read((db,reader)=>f.runtime.librarySearch(db,reader,keys,false,'project','bound')),[hit]);assert.deepEqual(f.requestsLibrary.map(input=>input.kind==='bibliographySearch'?input.input.phase:null),['prepare','project']);assert.equal(f.held,0);assert.equal(f.blocked,false);assert.ok(f.events.indexOf('release')<f.events.indexOf('library-resources'));
});

test('changed SQL rows invalidate only the projected decision prefix after a library wait',async t=>{
  const f=await fixture(t);let projects=0;f.setCall(async input=>{if(input.kind!=='bibliographySearch')throw new Error('unexpected');if(input.input.phase==='prepare')return {kind:'bibliographySearch',decision:{kind:'needle',needle:'%%'}};projects++;if(projects===1)await f.db.exec("update bibliographic_items set title='Changed'");return {kind:'bibliographySearch',decision:{kind:'hits',hits:[{...hit,title:projects===1?item.title:'Changed'}]}};});const result=await f.runtime.read((db,reader)=>f.runtime.librarySearch(db,reader,keys,false,'project',''));assert.equal(result[0]?.title,'Changed');assert.deepEqual(f.requestsLibrary.map(input=>input.kind==='bibliographySearch'?input.input.phase:null),['prepare','project','project']);assert.equal(projects,2);
});

test('missing library binding preserves the original unavailable error without blocking admission',async t=>{
  const f=await fixture(t);f.setAvailable(false);assert.equal(await f.runtime.read(db=>f.runtime.activeLibrarySource(db,'paper')),false);await assert.rejects(f.runtime.read((db,reader)=>f.runtime.librarySearch(db,reader,keys,false,'project','')),error=>nativeError(error,'literature_citations_unavailable'));assert.equal(f.requestsLibrary.length,0);assert.equal(f.held,0);assert.equal(f.blocked,false);
});

test('resource package mismatch is rejected before a library call and never cached',async t=>{
  const f=await fixture(t);Object.defineProperty(f.resources,'key',{value:'other-package'});await assert.rejects(f.runtime.read(db=>f.runtime.importedKey(db,'paper')),error=>nativeError(error,'plugin_host_response_mismatch'));assert.equal(f.runtime.library,null);assert.equal(f.requestsLibrary.length,0);assert.equal(f.blocked,false);
});

test('library disappears between resource acquisition and decision with original unavailable error',async t=>{
  const f=await fixture(t);const get=f.service.bibliographyResources.bind(f.service);Object.assign(f.service,{async bibliographyResources(key:string){const result=await get(key);f.setAvailable(false);return result;}});await assert.rejects(f.runtime.read((db,reader)=>f.runtime.librarySearch(db,reader,keys,false,'project','')),error=>nativeError(error,'literature_citations_unavailable'));assert.equal(f.requestsLibrary.length,0);assert.equal(f.blocked,false);
});

test('candidate data error retains SourceData identity and nested Unavailable storage cause',async t=>{
  const f=await fixture(t);f.runtime.library=f.resources;await f.db.exec('drop table bibliographic_items');await assert.rejects(f.runtime.importedKey(f.db,'paper'),error=>{assert.ok(error instanceof Flow);assert.equal(error.kind,'fail');const cause=error.failure;assert.ok(cause.error instanceof WritingError);assert.equal(cause.error.kind,'Storage');assert.ok(cause.error.cause instanceof StorageError);assert.ok(cause.error.cause.cause instanceof DataError);assert.equal(cause.error.cause.cause.kind,'Unavailable');assert.equal(cause.cause.kind,'sourceData');if(cause.cause.kind==='sourceData'){assert.ok(cause.cause.error instanceof PluginDataError);assert.equal(cause.cause.error.packageKey,libraryKey);}return true;});
});

test('search SQL failure after preparation keeps the library request origin and original data diagnostic',async t=>{
  const f=await fixture(t);f.setCall(async input=>{assert.equal(input.kind,'bibliographySearch');await f.db.exec('drop table bibliographic_items');return {kind:'bibliographySearch',decision:{kind:'needle',needle:'%%'}};});await assert.rejects(f.runtime.read((db,reader)=>f.runtime.librarySearch(db,reader,keys,false,'project','')),error=>{assert.ok(nativeError(error,'storage_error'));assert.equal(error.packageKey,libraryKey);assert.equal(error.instanceId,'library-instance');assert.equal(error.requestId,'library-request-1');assert.equal(error.dataError?.resourceId,'literature.bibliography.citation-search');assert.equal(error.dataError?.phase,'prepare');return true;});assert.equal(f.blocked,false);
});

test('search year codec rejects out-of-range i32 instead of silently narrowing it',async t=>{
  const f=await fixture(t);await f.db.run('update bibliographic_items set issued_year=?1',[2147483648n]);await assert.rejects(f.resources.search(f.db,'[]',false,'project','%%'),error=>{assert.ok(error instanceof PluginDataError);assert.equal(error.resourceId,'literature.bibliography.citation-search');assert.equal(error.phase,'read');return true;});
});

test('unexpected catalog capture exception keeps its identity and fences original admission',async t=>{
  const f=await fixture(t),unexpected=Symbol('capture');f.runtime.library=f.resources;Object.assign(f.resources.catalog.main,{async read(){throw unexpected;}});await assert.rejects(f.runtime.read((db,reader)=>f.runtime.libraryItem(db,reader,'paper')),error=>error===unexpected);assert.equal(f.blocked,true);assert.equal(f.held,0);assert.equal(f.requestsLibrary.length,0);
});

test('catalog capture failure retains library data error before projection and JSON conversion',async t=>{
  const f=await fixture(t);await f.db.exec("update bibliographic_items set issued_year='invalid'");await assert.rejects(f.runtime.read((db,reader)=>f.runtime.libraryItem(db,reader,'paper')),error=>{assert.ok(nativeError(error,'bibliography_import'));assert.equal(error.packageKey,libraryKey);assert.equal(error.pluginId,'literature_library');assert.equal(error.dataError?.resourceId,'literature.catalog.item-main');assert.match(error.message,/文献数据库操作失败/);return true;});assert.equal(f.requestsLibrary.length,0);assert.equal(f.blocked,false);
});

test('catalog item captures actual main/related rows and preserves JSON integer serialization',async t=>{
  const f=await fixture(t);await f.db.exec("insert into creators values('creator','Family','Given','');insert into item_creators values('paper','creator','author',0)");f.setCall(input=>{assert.equal(input.kind,'project');if(input.kind!=='project')throw new Error('unexpected');assert.deepEqual(input.input.request,{kind:'get',id:'paper'});assert.equal(input.input.items[0]?.main.rows[0]?.[0]?.value,'paper');assert.equal(input.input.items[0]?.related?.creators.rows[0]?.[0]?.value,'Family');return {kind:'projection',outcome:{kind:'success',items:[{...item,attachments:[{id:'attachment',displayName:'file.pdf',mimeType:'application/pdf',byteSize:9007199254740993n,contentSha256:'a'.repeat(64)}]}]}};});const result=await f.runtime.read((db,reader)=>f.runtime.libraryItem(db,reader,'paper'));assert.deepEqual(result,{...wireItem,issuedYear:2024n,attachments:[{id:'attachment',displayName:'file.pdf',mimeType:'application/pdf',byteSize:9007199254740993n,contentSha256:'a'.repeat(64)}]});assert.equal(f.requestsLibrary.length,1);
});

for(const mode of ['notFound','wrongId','empty','multiple'] as const)test('catalog projection '+mode+' preserves rejection identity or stage mismatch',async t=>{
  const f=await fixture(t);f.setCall(()=>({kind:'projection',outcome:mode==='notFound'?{kind:'notFound'}:{kind:'success',items:mode==='wrongId'?[{...item,id:'other'}]:mode==='multiple'?[item,item]:[]}}));await assert.rejects(f.runtime.read((db,reader)=>f.runtime.libraryItem(db,reader,'paper')),error=>{assert.ok(nativeError(error,mode==='notFound'?'bibliography_import':'plugin_host_response_mismatch'));if(mode==='notFound'){assert.equal(error.packageKey,libraryKey);assert.equal(error.instanceId,'library-instance');assert.equal(error.requestId,'library-request-1');assert.match(error.message,/找不到文献或附件/);}return true;});assert.equal(f.blocked,false);
});

for(const draft of [null,4n,true,'title',[],{doi:3n,title:false}] satisfies readonly JsonValue[])test('matchLibrary preserves scalar/array draft '+JSON.stringify(typeof draft)+' without invalid property access',async t=>{
  const f=await fixture(t);f.setCall(input=>{assert.equal(input.kind,'planBibliographyCandidates');if(input.kind==='planBibliographyCandidates')assert.deepEqual(input.input,{doi:'',title:'',primary:null,fallback:null});return {kind:'bibliographyCandidates',plan:{kind:'ready',ids:[],exactDoi:false}};});assert.equal(await f.runtime.read((db,reader)=>f.runtime.matchLibrary(db,reader,draft)),null);assert.equal(f.requests[0]?.kind,'bibliographyAdoption');assert.equal(f.blocked,false);
});

test('candidate planning retains DOI primary, title fallback and ordered captured items before adoption',async t=>{
  const f=await fixture(t),draft={doi:'https://doi.org/10.1234/EXAMPLE',title:item.title};f.setCall(input=>{if(input.kind==='project')return {kind:'projection',outcome:{kind:'success',items:[item]}};if(input.kind!=='planBibliographyCandidates')throw new Error('unexpected');assert.equal(input.input.doi,item.doi);if(input.input.primary===null)return {kind:'bibliographyCandidates',plan:{kind:'query',query:'doi',parameter:item.doi}};assert.deepEqual(input.input.primary,['paper']);if(input.input.fallback===null)return {kind:'bibliographyCandidates',plan:{kind:'query',query:'titleFallback',parameter:item.title}};assert.deepEqual(input.input.fallback,['paper']);return {kind:'bibliographyCandidates',plan:{kind:'ready',ids:['paper'],exactDoi:true}};});f.setDecide(input=>{assert.equal(input.kind,'bibliographyAdoption');if(input.kind!=='bibliographyAdoption'||input.input.kind!=='matchLibrary')throw new Error('unexpected');assert.equal(input.input.normalizedDoi,item.doi);assert.equal(input.input.exactDoi,true);assert.deepEqual(input.input.draft,draft);assert.deepEqual(input.input.candidates,[{...wireItem,issuedYear:2024n}]);return {kind:'bibliographyAdoption',decision:{kind:'libraryMatched',item:{some:{matched:true}}}};});assert.deepEqual(await f.runtime.read((db,reader)=>f.runtime.matchLibrary(db,reader,draft)),{some:{matched:true}});assert.equal(f.requestsLibrary.length,4);assert.equal(f.held,0);
});

for(const method of ['importedKey','sourceExists','candidates'] as const)test('unexpected '+method+' exception propagates unchanged and fences original admission',async t=>{
  const f=await fixture(t),unexpected=Symbol(method);f.runtime.library=f.resources;Object.assign(f.resources,{[method]:async()=>{throw unexpected;}});if(method==='candidates')f.setCall(()=>({kind:'bibliographyCandidates',plan:{kind:'query',query:'title',parameter:item.title}}));await assert.rejects(f.runtime.read<unknown>((db,reader)=>method==='importedKey'?f.runtime.importedKey(db,'paper'):method==='sourceExists'?f.runtime.activeLibrarySource(db,'paper'):f.runtime.matchLibrary(db,reader,{title:item.title})),error=>error===unexpected);assert.equal(f.blocked,true);assert.equal(f.held,0);
});

test('resume keeps unexpected digest failures distinct from known Io and need mismatch',async t=>{
  const f=await fixture(t),original=Reader.libraryDigest,reader=new Reader(),input:CatalogInput={kind:'bibliographySearch',input:{phase:'prepare',query:''}},unexpected=Symbol('digest');try{Object.assign(Reader,{libraryDigest(){throw unexpected;}});await assert.rejects(f.runtime.resume(reader,{kind:'Library',input}),error=>error===unexpected);Object.assign(Reader,{libraryDigest(){throw Flow.need({kind:'Recapture'});}});await assert.rejects(f.runtime.resume(reader,{kind:'Library',input}),error=>nativeError(error,'plugin_host_response_mismatch'));Object.assign(Reader,{libraryDigest(){throw Flow.original(new WritingError('Io',new Error('synthetic digest failure')));}});await assert.rejects(f.runtime.resume(reader,{kind:'Library',input}),error=>{assert.ok(nativeError(error,'storage_error'));assert.match(error.message,/synthetic digest failure/);return true;});const foreign=Flow.original(new Error('unexpected domain'));Object.assign(Reader,{libraryDigest(){throw foreign;}});await assert.rejects(f.runtime.resume(reader,{kind:'Library',input}),error=>error===foreign);}finally{Object.assign(Reader,{libraryDigest:original});}assert.equal(f.requestsLibrary.length,0);
});
