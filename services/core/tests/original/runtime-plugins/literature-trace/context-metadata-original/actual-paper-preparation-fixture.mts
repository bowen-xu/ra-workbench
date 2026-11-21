import {type MutableDto, copyDto} from '../../../serde-value.mts';
import {allArrays as readArrayRows} from '../../../../../src/storage/positional-sql.mts';
/** Complete original paper_preparation.rs helpers, reusing the unique Core context oracle. */
import type {Connection} from '../../../../../src/storage/connection.mts';
import {PrepareRequest,type PaperAiReadingImageAssetDraft,type PaperContextRequest,type PaperAiReadingPrepareResult} from '../../../../../src/ai/paper-reading-contracts.mts';
import {attachment} from '../../../docling/preparation/fixture.mts';
import * as contextFixture from '../../../ai/authenticated-original/literature-context-fixture.mts';
import {actualPackage} from './actual-package-fixture.mts';
import {Fixture,withDb,must} from './actual-matrix-fixture.mts';
import {json} from './actual-analysis-template-fixture.mts';
export async function expectedPreview(db:Connection,request:PaperContextRequest){const[catalog]=await actualPackage(),package_=must((await catalog.discover()).packages[0]);return contextFixture.expectedPreview(catalog,package_,db,request);}
export async function seedSnapshot(db:Connection,paper:string,prepared:PaperAiReadingPrepareResult,imageHashes:ReadonlyMap<string,string>){const[catalog]=await actualPackage(),package_=must((await catalog.discover()).packages[0]);return contextFixture.seedSnapshot(catalog,package_,db,paper,prepared,imageHashes);}
export function seed(f:Fixture){return seedForPaper(f,'paper');}
export async function seedForPaper(f:Fixture,paper:string){await attachment(f.store,paper,'selected','a'.repeat(64));const raw={pages:{'1':{page_no:1,size:{width:200.0,height:400.0}}},texts:[{self_ref:'#/texts/0',text:'Prepared evidence Ω',prov:[{page_no:1,bbox:{l:20.0,t:40.0,r:120.0,b:80.0}}]}],tables:[{self_ref:'#/tables/0',data:null,prov:[{page_no:1,bbox:{l:20.0,t:100.0,r:120.0,b:140.0}}]}],pictures:[{self_ref:'#/pictures/0',label:'figure',prov:[{page_no:1,bbox:{l:20.0,t:160.0,r:120.0,b:240.0}}]}]};await withDb(f.store,db=>db.run("insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values('prepare-parse',?1,'selected',?2,'fixture','success','success',?3,'{}','now','now')",[paper,'a'.repeat(64),json(raw)]));}
export function draft(id:string,bytes:Uint8Array):MutableDto<PaperAiReadingImageAssetDraft>{return copyDto<PaperAiReadingImageAssetDraft>({contextItemId:id,dataUrl:'data:image/png;base64,'+Buffer.from(bytes).toString('base64')});}
export function request(images:readonly PaperAiReadingImageAssetDraft[]){return new PrepareRequest('paper',['selected'],images);}
export function counts(f:Fixture){return withDb(f.store,async db=>{const statement=await db.prepare("select (select count(*) from paper_context_snapshots),(select count(*) from content_objects where relative_path like 'ai-reading-images/%')");try{return (await readArrayRows(statement, []))[0];}finally{await statement.finalize();}});}
