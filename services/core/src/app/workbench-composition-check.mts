import {openNoteProjectionRuntime} from '../notes/catalog/node-runtime.mts';
import type {ProjectionRuntime} from '../notes/projection-functions.mts';
import type {BindValue} from '@appthreat/sqlite3';
import type {Connection} from '../storage/connection.mts';
import type {NoteDocument} from '../notes/model.mts';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
// Original isolated development acceptance entry, retaining production store/HBS owners and synthetic-path guards.
import fs from 'node:fs/promises';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {encodeCanonicalJsonValue,encodePrettyJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {AppStore,AppStorePorts} from '../storage/index.mts';
import {MIGRATIONS} from '../storage/migrations.mts';
import {RuntimeEvents} from '../runtime-events.mts';
import {importStartup} from '../structured-resources/index.mts';
import * as notes from '../notes/hbs.mts';
import {NoteDocumentSerde} from '../notes/model.mts';
import {commit} from '../hbs-storage/index.mts';
import {sources} from './core-sources.mts';
import {requireDevelopmentBuild} from './development-build.mts';
async function count(db:Connection,sql:string,args:readonly BindValue[]=[]):Promise<bigint>{
 const statement=await db.prepare(sql,{integerMode:'bigint'});
 try{await statement.bind([...args]);const row=await statement.get({rowMode:'array'});if(row!==undefined&&!Array.isArray(row))throw new Error('InvalidColumnType(0,Integer)');const value=row?.[0];if(typeof value!=='bigint')throw new Error('InvalidColumnType(0,Integer)');return toI64(value);}finally{await statement.finalize();}
}
async function open(directory:string,projection:ProjectionRuntime){return AppStore.openWithPaths({dataDirectory:directory,agentConfigurationDirectory:join(directory,'configuration')},AppStorePorts.withEvents(new RuntimeEvents(()=>undefined),{...sources(),noteProjectionRuntime:projection}));}
async function finishCoreStartup(store:AppStore){const db=await store.connection();try{await importStartup(store.paperReadingSource(),db.raw,{catalog:null,presentations:[],contexts:[]},store.writingResourceSource());}finally{await db.close();}}
type ObjectValue={ [key:string]:JsonValue };
function object(value:JsonValue):ObjectValue{if(value===null||typeof value!=='object'||Array.isArray(value))throw new Error('expected original JSON object');return value as ObjectValue;}
function under(root:string,file:string){const tail=relative(root,file);return tail===''||!tail.startsWith('..')&&!isAbsolute(tail);}
export async function run(repositoryRoot=fileURLToPath(new URL('../../../../',import.meta.url)),print=(value:string)=>process.stdout.write(value+'\n')){requireDevelopmentBuild();const root=await fs.realpath(repositoryRoot),allowed=join(root,'.tmp');await fs.mkdir(allowed,{recursive:true});if(await fs.realpath(allowed)!==allowed)throw new Error('composition acceptance requires the repository .tmp directory');const parentInput=join(allowed,'plugin-architecture/runtime');await fs.mkdir(parentInput,{recursive:true});const parent=await fs.realpath(parentInput);if(!under(allowed,parent))throw new Error('composition acceptance data directory escapes repository .tmp');const directory=join(parent,`composition-${randomUUID()}`);await fs.mkdir(directory);const projection=await openNoteProjectionRuntime();let activeStore:AppStore|undefined,failure:unknown;let failed=false;try{const store=await open(directory,projection);activeStore=store;await finishCoreStartup(store);const page=randomUUID(),operation=randomUUID(),document=readShape(NoteDocumentSerde.shape,{schemaVersion:1n,pageId:page,blocks:[{id:'core-composition-block',type:'paragraph',props:{},content:{kind:'inline',items:[{type:'text',text:'Core initial text',styles:[]}]},children:[]}]}) as NoteDocument;let expected:JsonValue,migrationCount:bigint;
{const db=await store.connection();try{const initial=object(await notes.seed(db.raw,page,document)),saved=structuredClone(initial.saved!);const blocks=object(saved).blocks as JsonValue[],content=object(blocks[0]!).content,items=object(content!).items as JsonValue[];object(items[0]!).text='Core persisted candidate';const version=initial.version;if(typeof version!=='bigint')throw new Error('missing note version');const result=object(await commit(store.generationPolicySource(),store.paperReadingSource(),db.raw,'note',page,{id:operation,expectedVersion:version,saved,baseline:initial.baseline!}));expected=result.snapshot!;if(!rustEqual(object(expected).saved,saved)||!rustEqual(object(expected).baseline,initial.baseline))throw new Error('Core HBS save did not preserve the independent review baseline');migrationCount=await count(db.raw,'select count(*) from schema_migrations');if(migrationCount!==BigInt(MIGRATIONS.length))throw new Error('Core store did not apply the complete shared migration history');}finally{await db.close();}}
await store.sharedAgentConnection().close();activeStore=undefined;const reopened=await open(directory,projection);activeStore=reopened;await finishCoreStartup(reopened);{const db=await reopened.connection();try{if(!rustEqual(await notes.read(db.raw,page),expected!))throw new Error('Core note/HBS state changed after production store reopen');if(await count(db.raw,"select count(*) from hbs_commit_receipts where kind='note' and resource_id=?1 and request_id=?2",[page,operation])!==1n)throw new Error('Core note save lost or duplicated its durable receipt');}finally{await db.close();}}await reopened.sharedAgentConnection().close();activeStore=undefined;const receipt={selectedPlugins:[],productionStoreFreshOpen:true,productionStructuredStartup:true,productionCoreNoteCommit:true,independentHbsBaselinePreserved:true,productionStoreReopen:true,durableHbsReceiptCount:1n,migrationCount:migrationCount!,expectedMigrationCount:BigInt(MIGRATIONS.length),syntheticDataDirectory:directory,pageId:page,operationId:operation};await fs.writeFile(join(directory,'receipt.json'),encodePrettyJsonValue(receipt));print(Buffer.from(encodeCanonicalJsonValue({ok:true,selectedPlugins:[],receiptPath:join(directory,'receipt.json')})).toString('utf8'));}catch(cause){failed=true;failure=cause;throw cause;}finally{try{if(activeStore!==undefined)await activeStore.sharedAgentConnection().close();}catch(cleanup){if(failed)throw new AggregateError([failure,cleanup],'composition_store_cleanup_failed');throw cleanup;}projection.close();}}
