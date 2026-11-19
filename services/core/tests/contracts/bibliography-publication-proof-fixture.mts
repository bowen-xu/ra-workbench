/** Original fixed public SQL resources; validated against Core ASSETS below. */
export const statements:Readonly<Record<string,string>>={
  "project-bibliography-projection-entries.v1.sql": "select e.bibtex_entry from manuscript_bibliography_entries e join manuscript_bibliography_members m on m.entry_id=e.id\n                where m.manuscript_id=?1 and m.relative_path=?2 order by e.citation_key\n",
  "project-bibliography-projection-files.v1.sql": "select relative_path,support_content,content_hash from manuscript_bibliography_files where manuscript_id=?1 order by relative_path\n",
  "project-bibliography-projection-hashes.v1.sql": "select relative_path,content_hash from manuscript_bibliography_files where manuscript_id=?1\n",
  "project-bibliography-projection-record.v1.sql": "update manuscript_bibliography_files set content_hash=?3 where manuscript_id=?1 and relative_path=?2\n",
  "project-bibliography-proof-bindings.v1.sql": "select source_item_id,citation_key,bibtex_entry,state from citation_bindings where manuscript_id=?1 order by source_item_id\n",
  "project-bibliography-proof-entries.v1.sql": "select id,citation_key,original_key,original_bibtex,imported_draft_json,bibtex_entry,literature_item_id,library_snapshot_json from manuscript_bibliography_entries where manuscript_id=?1 order by id\n",
  "project-bibliography-proof-files.v1.sql": "select relative_path,original_content,support_content from manuscript_bibliography_files where manuscript_id=?1 order by relative_path\n",
  "project-bibliography-proof-members.v1.sql": "select relative_path,entry_id from manuscript_bibliography_members where manuscript_id=?1 order by relative_path,entry_id\n",
  "project-bibliography-registered.v1.sql": "select relative_path from manuscript_bibliography_files where manuscript_id=?1 order by relative_path\n",
  "project-bibliography-supplemental-entries.v1.sql": "select id,bibtex_entry from manuscript_bibliography_entries where manuscript_id=?1 order by citation_key\n",
  "project-bibliography-supplemental-members.v1.sql": "select relative_path from manuscript_bibliography_members where manuscript_id=?1 and entry_id=?2\n",
  "project-bibliography-supplemental-support.v1.sql": "select support_content from manuscript_bibliography_files where manuscript_id=?1 and relative_path=?2\n"
};
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {PublicationInput,PublicationDecision} from '@research-assistant/workbench-backend-sdk/writing-bibliography';
import {PublicationDecisionSerde} from '@research-assistant/workbench-backend-sdk/writing-bibliography';
import type {Input,Decision,ManuscriptFile} from '@research-assistant/workbench-backend-sdk/writing-project';
import {fixture as baseFixture,id,key,manuscript,status,extraStatements} from './bibliography-read-runtime-fixture.mts';
import {statements as baseStatements} from './bibliography-row-rekey-fixture.mts';
import {preparationStatements} from './bibliography-mutation-routing-fixture.mts';
import {ASSETS} from '../../src/runtime-plugins/writing-projects/files/bibliography/grants.mts';
import {Sql} from '../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {FileOperation} from '../../src/runtime-plugins/writing-projects/files.mts';
import {ScopedTextFiles} from '../../src/scoped-text-files.mts';
import {PublicationProofs,PublicationProofCache} from '../../src/storage/publication-proofs.mts';
import type {Connection} from '../../src/storage/connection.mts';
export {id,key};
export const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
export const originalText='@article{old,title={原稿}}',nextText='@article{new,title={迁移后}}',oldHash=sha(originalText),nextHash=sha(nextText);
const proof=PublicationDecisionSerde.decode(Buffer.from(JSON.stringify({kind:'proof',fingerprint:Array.from({length:32},(_,i)=>i)})));
assert.equal(proof.kind,'proof');if(proof.kind!=='proof'||proof.fingerprint===null)throw new Error('invalid finite proof');
export const fingerprint=proof.fingerprint;
/** Real SQLite, Runtime/Reader, proofs and scoped file I/O. Native decisions, resource rows,
 * indexing and admission are finite ports. No private plugin policy or deployed schema migration.
 */
export function defaultPublication(input:PublicationInput):PublicationDecision{switch(input.kind){case'proof':return input.input.stats.kind==='unqueried'?{kind:'needStats',paths:['main.tex','refs.bib']}:{kind:'proof',fingerprint};case'sourcePaths':return {kind:'sourcePaths',paths:['main.tex']};case'declarations':return {kind:'declarations',declared:['refs.bib']};case'target':return {kind:'target',target:'refs.bib',declared:input.declared};case'supplemental':return {kind:'supplemental',projection:{entries:[],supportPaths:[]}};case'content':return input.file.automatic===null?{kind:'needAutomatic'}:{kind:'content',content:{content:nextText,sha256:nextHash}};case'compare':return {kind:'compared',result:{kind:'write',expected:oldHash}};case'verify':return {kind:'verified',matches:true};case'retention':return {kind:'retained',keys:['keep']};default:throw new Error('unexpected finite publication '+input.kind);}}
export async function fixture(t:TestContext){
 const f=await baseFixture(t);Object.assign(f.operation,{fileError:FileOperation.prototype.fileError});const db=f.db,run=path.resolve('.tmp/stages-3/bibliography-publication-proof/files');
 await mkdir(run,{recursive:true});const directory=await mkdtemp(path.join(run,'case-')),diskId=randomUUID(),root=path.join(directory,diskId,'source');
 t.after(()=>rm(directory,{recursive:true,force:true}));const access=new ScopedTextFiles(directory,diskId);
 await access.save('main.tex','\\bibliography{refs}',null);await access.save('refs.bib',originalText,null);
 const physical:string[]=[],indexes:{path:string;bytes:bigint;hash:string}[]=[];let ioFault:{method:string;cause:unknown}|null=null,indexError:unknown=undefined;
 const io=new Proxy(access,{get(target,property){const value:unknown=Reflect.get(target,property);if(typeof value!=='function')return value;return (...args:unknown[])=>{assert.equal(f.held,0,'physical file operation must not hold SQL guard');physical.push(String(property)+':'+String(args[0]??''));if(ioFault?.method===property)throw ioFault.cause;return Reflect.apply(value,target,args);};}});
 Object.assign(f.operation.store,{manuscriptFiles(manuscriptId:string){assert.equal(manuscriptId,id);return io;}});
 for(const[name,text]of Object.entries(statements)){const asset=ASSETS.find(([name_])=>name_===name);assert.ok(asset,name);assert.equal(sha(text),asset[1],name);}
 await db.exec('alter table manuscript_bibliography_files add column relative_path text;alter table manuscript_bibliography_files add column content_hash text;alter table manuscript_bibliography_files add column original_content text;create table synthetic_file_index(manuscript_id text,path text,kind text,bytes integer,hash text)');
 await db.run('insert into manuscript_bibliography_files(manuscript_id,relative_path,content_hash,original_content,support_content)values(?1,?2,?3,?4,?5)',[id,'refs.bib',oldHash,originalText,'support']);
 await db.run('update managed_bibliographies set content_hash=?1',[oldHash]);
 const sql:unknown=Reflect.construct(Sql,[new Map(Object.entries({...baseStatements,...extraStatements,...preparationStatements,...statements})),null]);assert.ok(sql instanceof Sql);Object.defineProperty(f.runtime,'sql',{value:sql});
 const proofs=new PublicationProofs(new PublicationProofCache());Object.assign(f.operation.store,{publicationProofs(){return proofs;}});
 Object.assign(f.operation.resources,{async index(connection:Connection,manuscriptId:string,file:string,kind:string,bytes:bigint,hash:string){assert.equal(connection,db);assert.equal(f.held,1);assert.equal(typeof bytes,'bigint');if(indexError!==undefined)throw indexError;await connection.run('insert into synthetic_file_index values(?1,?2,?3,?4,?5)',[manuscriptId,file,kind,bytes,hash]);indexes.push({path:file,bytes,hash});}});
 const files:readonly ManuscriptFile[]=[{manuscriptId:id,relativePath:'main.tex',kind:'tex',sizeBytes:19n,sha256:sha('\\bibliography{refs}'),modifiedAt:'time'},{manuscriptId:id,relativePath:'refs.bib',kind:'bib',sizeBytes:BigInt(Buffer.byteLength(originalText)),sha256:oldHash,modifiedAt:'time'}];
 let onPublication:(input:PublicationInput)=>PublicationDecision|Promise<PublicationDecision>=defaultPublication;
 const decide=async(input:Input):Promise<Decision>=>{switch(input.kind){case'getProject':return {kind:'project',manuscript:{...manuscript,rootPath:root}};case'listFiles':return {kind:'files',files};case'citationMetadata':return {kind:'bibliographyStatus',status:{...status,contentHash:oldHash}};case'bibliographyPublication':return {kind:'bibliographyPublication',decision:await onPublication(input.input)};default:throw new Error('unexpected fixture Native '+input.kind);}};
 f.setDecide(decide);
 return Object.assign(f,{access,io,directory,diskId,root,physical,indexes,proofs,files,decide,setPublication(value:typeof onPublication){onPublication=value;},setIoFault(method:string,cause:unknown){ioFault={method,cause};},setIndexError(cause:unknown){indexError=cause;}});
}
