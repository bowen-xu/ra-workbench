import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original fixed structured_hbs_fixture.rs preparation; no HBS/UI acceptance.
import fs from 'node:fs/promises';
import {join,dirname,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CatalogDraftSerde} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {CatalogItem} from '@research-assistant/workbench-backend-sdk/catalog';
import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import type {StructuredReadingUnit} from '@research-assistant/workbench-backend-sdk/reading-units';
import {decodeJsonValue,encodeJsonValue,encodePrettyJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {AppStore,AppStorePorts} from '../../storage/index.mts';
import {RuntimePluginCatalog} from '../../runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {RuntimeEvents} from '../../runtime-events.mts';
import * as resources from '../../structured-resources/index.mts';
import {ResourceSerde,StartupImportResultSerde,type StartupImportResult} from '../../structured-resources/model.mts';
import {sources} from '../core-sources.mts';
import {requireDevelopmentBuild} from '../development-build.mts';
const FLAG='--structured-hbs-fixture',TITLE='Native HBS GUI fixture',UNIT_TITLE='HBS fixture question',BODY='Synthetic HBS pending reading text.';
export function packageArgument(args:readonly string[]):string|null{
  if(args.length===2&&args[1]===FLAG)return args[0]!;
  if(args.some(value=>value===FLAG||value.startsWith('--structured-hbs-fixture=')))throw new Error('usage: literature-catalog-check <controlled-package-directory> --structured-hbs-fixture');
  return null;
}
export async function run(packageRoot:string,repositoryRoot=fileURLToPath(new URL('../../../../../',import.meta.url)),print=(text:string)=>process.stdout.write(text+'\n')):Promise<void>{
  checkFeatures();
  const catalog=new RuntimePluginCatalog(packageRoot),listing=await catalog.discover();if(listing.packages.length!==1||!isJsonObject(listing.packages[0]!.manifest)||listing.packages[0]!.manifest.id!=='literature_library')throw new Error('structured HBS fixture requires exactly one independent literature package');const key=listing.packages[0]!.packageKey;
  const root=await fs.realpath(repositoryRoot),temporary=join(root,'.tmp'),parent=join(temporary,'runtime-plugins');await fs.mkdir(parent,{recursive:true});
  const parentReal=await fs.realpath(parent),tail=relative(temporary,parentReal);if(tail.startsWith('..')||isAbsolute(tail))throw new Error('structured HBS fixture requires the repository .tmp directory');
  const directory=await fs.realpath(await fs.mkdtemp(join(parent,'l07-hbs-fixture-'))),ownerRelative=relative(await fs.realpath(parent),directory);if(ownerRelative.startsWith('..')||isAbsolute(ownerRelative))throw new Error('structured HBS fixture directory escaped the repository temporary owner');
  const storePath=join(directory,'store'),store=await AppStore.openWithPaths({dataDirectory:storePath,agentConfigurationDirectory:join(directory,'configuration')},AppStorePorts.withEvents(new RuntimeEvents(()=>undefined),sources())),service=new LiteratureTraceService(catalog);
  let prepared:{ok:true;value:Record<string,JsonValue>}|{ok:false;error:unknown};try{prepared={ok:true,value:await prepare(store,service,key)};}catch(error){prepared={ok:false,error};}
  let stopped:{ok:true}|{ok:false;error:unknown};try{await service.shutdown();stopped={ok:true};}catch(error){stopped={ok:false,error};}
  let result:{ok:true;value:Record<string,JsonValue>}|{ok:false;error:unknown};
  if(!prepared.ok)result={ok:false,error:stopped.ok?prepared.error:new Error(`fixture preparation failed: ${String(prepared.error)}; service shutdown failed: ${String(stopped.error)}`)};else if(!stopped.ok)result={ok:false,error:stopped.error};else result={ok:true,value:prepared.value};
  const serviceReleased=service.strongCount()===1,database=store.sharedAgentConnection();let closeError:unknown;try{await database.shutdown();}catch(error){closeError=error;}database[Symbol.dispose]();store[Symbol.dispose]();service[Symbol.dispose]();
  if(closeError!==undefined)throw closeError;if(!serviceReleased)throw new Error('structured HBS fixture still has an operation owner after shutdown');if(!result.ok)throw result.error;
  const receipt=result.value;Object.assign(receipt,{status:'prepared-structured-hbs-gui-fixture',packageKey:key,store:storePath,shutdown:{service:'passed',database:'passed',serviceStoreRuntimeDropped:true},scope:'Fixed synthetic preparation through original catalog, manual reading-unit and startup owners only; no HBS commit, Keep, preservation write, model, PDF or GUI acceptance.'});
  const path=join(directory,'fixture.json'),output=await fs.open(path,'wx');try{const bytes=encodePrettyJsonValue(receipt);let offset=0;while(offset<bytes.length){const written=(await output.write(bytes,offset,bytes.length-offset,null)).bytesWritten;if(!written)throw new Error('failed to write whole buffer');offset+=written;}await output.sync();}finally{await output.close();}
  print(Buffer.from(encodeJsonValue({receipt:path,status:receipt.status!,store:storePath})).toString('utf8'));
}
function checkFeatures():void{try{requireDevelopmentBuild();}catch{throw new Error('structured HBS fixture requires debug --no-default-features --features development-data');}}
async function prepare(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
  const draft=CatalogDraftSerde.decode(encodeJsonValue({id:null,itemType:'journalArticle',title:TITLE,issuedYear:2026n,rawBibtex:null,sourceKind:null,creators:[],tags:[]})),paper=await service.saveCatalog(store.sharedAgentConnection(),key,draft);normalizeUuid(paper.id);
  if(paper.itemType!=='journalArticle'||paper.title!==TITLE||paper.issuedYear!==2026||paper.trashedAt!==null||paper.doi!==''||paper.creators.length!==0||paper.tags.length!==0)throw new Error('fixed catalog readback differs from the original save result');
  const saved=await service.readingUnits(store.sharedAgentConnection(),key,{kind:'save',draft:{id:null,projectId:null,paperId:paper.id,unitKind:UNIT_KIND,title:UNIT_TITLE,body:BODY,epistemicRole:'working_note',anchorId:null,evidenceStance:null,evidenceRationale:null,expectedRevision:null,changeReason:'structured_hbs_gui_fixture'}});
  if(saved.kind!=='unit')throw new Error('manual reading-unit save returned a list');const unit=saved.value;normalizeUuid(unit.id);
  if(unit.paperId!==paper.id||unit.projectId!==null||unit.templateField!==null||unit.unitKind!==UNIT_KIND||unit.title!==UNIT_TITLE||unit.body!==BODY||unit.provenanceKind!=='human_original'||unit.epistemicRole!=='working_note'||unit.revision!==1n||unit.evidenceCount!==0n)throw new Error('fixed manual reading-unit readback differs from original save semantics');
  const startup=await service.structuredStartup(store.sharedAgentConnection(),key,{catalog:null,presentations:[],contexts:[]},null);return readback(store,paper,unit,startup);
}
const UNIT_KIND='research_question';
async function readback(store:AppStore,paper:CatalogItem,unit:StructuredReadingUnit,startup:StartupImportResult):Promise<Record<string,JsonValue>>{
  if(!rustEqual(startup.paperIds,[paper.id])||startup.importedPaperCount!==1n||startup.deferredPaperIds.length!==0||startup.deferredContextIds.length!==0)throw new Error('original startup did not finish the fixed paper import');
  const db=await store.connection();try{
    const all=await resources.list(db.raw,paper.id),readings=all.filter(resource=>resource.kind==='structuredReading');if(readings.length!==1)throw new Error('original startup did not produce exactly one reading resource');const resource=readings[0]!;normalizeUuid(resource.id);
    if(resource.paperId!==paper.id||resource.revision<1n||resource.reviewBaseline!==null||resource.reviewedFieldIds.length!==0||!resource.pendingFieldIds.includes(UNIT_KIND))throw new Error('original reading resource is not an unreviewed pending candidate');
    if(resource.content===null)throw new Error('original reading content is absent');const content=resource.content.some;if(!isJsonObject(content))throw new Error('original active fields are absent');
    const fields=content.fields;if(!Array.isArray(fields))throw new Error('original active fields are absent');const active=fields.filter(field=>isJsonObject(field)&&field.field===UNIT_KIND);if(active.length!==1)throw new Error('research question is not an exact active field');
    const field=active[0];if(!isJsonObject(field))throw new Error('active field is not an object');const statements=field.statements;if(!Array.isArray(statements))throw new Error('active field has no statements');if(statements.length!==1)throw new Error('active field does not contain the one original unit');const statement=statements[0];if(!isJsonObject(statement))throw new Error('active statement is not an object');const expectedId=`legacy-${unit.id}`;
    if(field.status!=='filled'||statement.id!==expectedId||statement.text!==BODY||statement.epistemicRole!=='working_note'||!rustEqual(statement.evidenceItemIds,[]))throw new Error('original legacy statement lost its actual unit identity or fixed body');
    const retained=Array.isArray(content.retainedFields)?content.retainedFields:[];if(retained.some(field=>isJsonObject(field)&&Array.isArray(field.statements)&&field.statements.some(statement=>isJsonObject(statement)&&(statement.id===expectedId||statement.text===BODY))))throw new Error('the fixed active candidate was incorrectly retained');
    const preservation=await db.raw.get("select count(*) as count from hbs_preservations where kind='structured' and resource_id=?1",[resource.id]),commits=await db.raw.get("select count(*) as count from hbs_commit_receipts where kind='structured' and resource_id=?1",[resource.id]);if((preservation?.count!==0n&&preservation?.count!==0)||(commits?.count!==0n&&commits?.count!==0))throw new Error('preparation unexpectedly performed an HBS preservation or commit');
    return{kind:'structured-hbs-gui-fixture',version:1n,paperId:paper.id,paperTitle:paper.title,unitId:unit.id,unitKind:unit.unitKind,unitRevision:unit.revision,unitBody:unit.body,resourceId:resource.id,resourceRevision:resource.revision,statementId:expectedId,startup:decodeJsonValue(StartupImportResultSerde.encode(startup)),resource:decodeJsonValue(ResourceSerde.encode(resource)),checks:{actualCoreIds:true,manualHumanOriginal:true,activeResearchQuestion:true,exactStatement:true,notRetained:true,baselineNull:true,unreviewed:true,pending:true,noPriorHbsPreservation:true,noPriorHbsCommit:true}};
  }finally{await db.close();}
}
