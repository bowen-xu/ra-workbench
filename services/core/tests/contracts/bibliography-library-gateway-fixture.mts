import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {TestContext} from 'node:test';
import {CatalogInputSerde,CatalogOutputSerde,type CatalogInput,type CatalogOutput,type CatalogItem} from '@research-assistant/workbench-backend-sdk/catalog';
import {Resources} from '../../src/runtime-plugins/literature-bibliography.mts';
import {fixture as runtimeFixture} from './bibliography-read-runtime-fixture.mts';

export const libraryKey='synthetic-library-package';
export const item:CatalogItem={id:'paper',itemType:'journalArticle',title:'Original title',abstractText:'',issuedYear:2024,containerTitle:'Journal',conferenceName:'',proceedingsTitle:'',place:'',volume:'',issue:'',pages:'',doi:'10.1234/example',url:'',language:'',bibtexKey:'imported',rawBibtex:null,readingStatus:'unread',creators:[],tags:[],attachments:[],projectIds:[],metadataSources:[],trashedAt:null,createdAt:'time',updatedAt:'time'};

/** Real Resources.load, AcceptedDataResource, catalog capture, SQLite, Runtime and Reader.
 * Catalog byte delivery, Native decisions and admission are finite fixture ports.
 * The SQL is the unchanged original public resource corpus, not plugin policy code.
 */
export async function fixture(t:TestContext){
  const f=await runtimeFixture(t),db=f.db;
  await db.exec(`create table bibliographic_items(id text primary key,item_type text not null default 'journalArticle',title text not null default '',abstract_text text not null default '',issued_year integer,container_title text not null default '',conference_name text not null default '',proceedings_title text not null default '',place text not null default '',volume text not null default '',issue text not null default '',pages text not null default '',url text not null default '',language text not null default '',bibtex_key text not null default '',raw_bibtex text,reading_status text not null default 'unread',created_at text not null default 'time',updated_at text not null default 'time',archived_at text,trashed_at text);
    create table identifiers(item_id text,kind text,normalized_value text,display_value text);
    create table item_creators(item_id text,creator_id text,role text,position integer);
    create table creators(id text,family_name text,given_name text,literal_name text);
    create table attachments(id text,item_id text,display_name text,content_sha256 text,created_at text);
    create table content_objects(sha256 text,mime_type text,byte_size integer);
    create table source_anchors(id text,item_id text);
    create table evidence_links(anchor_id text);
    create table project_items(project_id text,item_id text,added_at text);
    create table tags(id text,name text);
    create table item_tags(item_id text,tag_id text);
    create table metadata_provenance(item_id text,field_name text,source_kind text,confirmed_by_user integer);`);
  await db.run('insert into bibliographic_items(id,title,issued_year,container_title,bibtex_key)values(?1,?2,?3,?4,?5)',[item.id,item.title,item.issuedYear,item.containerTitle,item.bibtexKey]);
  await db.run('insert into identifiers values(?1,?2,?3,?3)',[item.id,'doi',item.doi]);
  const manifest={id:'literature_library'},loaded:string[]=[],requests:CatalogInput[]=[];
  let tamper:string|null=null,available=true;
  const catalog={async resource(packageKey:string,path:string){assert.equal(packageKey,libraryKey);loaded.push(path);if(path==='manifest.json')return {bytes:Buffer.from(JSON.stringify(manifest))};assert.match(path,/^data\/catalog-[a-z-]+\.v1\.sql$/);const bytes=await readFile(new URL(`../../../../tests/fixtures/native-resources-v1/literature/${path.slice(5)}`,import.meta.url));return {bytes:path===tamper?Buffer.concat([bytes,Buffer.from(' ') ]):bytes};}};
  async function load(){const owner:unknown=await Reflect.apply(Resources.load,Resources,[catalog,{packageKey:libraryKey,manifest}]);assert.ok(owner instanceof Resources);return owner;}
  const resources=await load();
  let onCall:(input:CatalogInput)=>CatalogOutput|Promise<CatalogOutput>=input=>{switch(input.kind){case'bibliographySearch':return input.input.phase==='prepare'?{kind:'bibliographySearch',decision:{kind:'needle',needle:'%%'}}:{kind:'bibliographySearch',decision:{kind:'hits',hits:[]}};case'planBibliographyCandidates':return {kind:'bibliographyCandidates',plan:{kind:'ready',ids:[],exactDoi:false}};case'project':return {kind:'projection',outcome:{kind:'success',items:[item]}};default:throw new Error('unexpected fixture library call '+input.kind);}};
  const service={async bibliographyResources(packageKey:string){assert.equal(packageKey,libraryKey);assert.equal(f.held,0,'resource await must release SQL guard');f.events.push('library-resources');return resources;},async bibliographyCall(packageKey:string,raw:CatalogInput){assert.equal(packageKey,libraryKey);assert.equal(f.held,0,'library await must release SQL guard');const input=CatalogInputSerde.decode(CatalogInputSerde.encode(raw));requests.push(input);f.events.push('library:'+input.kind);return {output:CatalogOutputSerde.decode(CatalogOutputSerde.encode(await onCall(input))),instanceId:'library-instance',requestId:'library-request-'+requests.length};}};
  Object.assign(f.operation.store,{nativeNoteTrace(){return available?{packageKey:libraryKey,service}:null;}});
  f.setDecide(input=>{if(input.kind==='bibliographyAdoption'&&input.input.kind==='matchLibrary')return {kind:'bibliographyAdoption',decision:{kind:'libraryMatched',item:null}};throw new Error('unexpected writing fixture call '+input.kind);});
  return Object.assign(f,{resources,service,requestsLibrary:requests,loaded,load,setTamper(path:string|null){tamper=path;},setAvailable(value:boolean){available=value;},setCall(value:typeof onCall){onCall=value;}});
}
