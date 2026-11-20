import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {RuntimePluginCatalog,type RuntimePluginPackage} from '../../src/runtime-plugins/index.mts';
import {AcceptedDataResource} from '../../src/runtime-plugins/data.mts';
import {MergeResources} from '../../src/runtime-plugins/literature-duplicate-merge/resources.mts';
import {UndoResources} from '../../src/runtime-plugins/literature-duplicate-undo/resources.mts';
import {DuplicateResources} from '../../src/runtime-plugins/literature-duplicates/resources.mts';
import {Execution} from '../../src/runtime-plugins/literature-duplicate-merge/execute.mts';
import {field,type ColumnCodec} from '../../src/data-interface/plugin-resources.mts';
import type {DataResourceGrant} from '@research-assistant/workbench-backend-sdk/data';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {DuplicateMergeSnapshotSerde,type DuplicateMergeSnapshot} from '@research-assistant/workbench-backend-sdk/duplicate-merge';
export const snapshot:DuplicateMergeSnapshot={classification:null,candidateId:'candidate',attachmentIds:[],identifierIds:[],anchorIds:[],addedProjectIds:[],addedTagIds:[],addedProvenanceFields:[],createdReadingState:false,mergedArchivedAt:null};
export const snapshotJson=new TextDecoder().decode(DuplicateMergeSnapshotSerde.encode(snapshot));
export const text=(value:string)=>({kind:'text',value} as const);
/** Real accepted fixed resources plus explicitly synthetic SQL grants for adversarial row sequences. */
export async function fixture(t:TestContext){
 const db=await sqlite3.open(':memory:');db.configure('integerMode','bigint');t.after(async()=>{db.authorizer(null);if(db.inTransaction)await db.exec('ROLLBACK');await db.close();});
 const key='c'.repeat(64),manifest={id:'literature_library'},package_:RuntimePluginPackage={packageKey:key,manifest},catalog=new RuntimePluginCatalog(path.resolve('.tmp/unused-duplicate-catalog')),resources:string[]=[];
 Object.assign(catalog,{async resource(selected:string,name:string){assert.equal(selected,key);resources.push(name);if(name==='manifest.json')return {bytes:encodeJsonValue(manifest)};assert.match(name,/^data\/[a-z0-9._-]+\.sql$/u);return {bytes:await readFile(path.resolve('tests/fixtures/native-resources-v1/literature',name.slice(5)))};}});
 const merge=await MergeResources.load(catalog,package_),undo=await UndoResources.load(catalog,package_),duplicates=await DuplicateResources.load(catalog,package_);let next=0;
 function sql(source:string,columns:readonly ColumnCodec[],parameters:readonly ColumnCodec[]=[]){const grant:DataResourceGrant={id:'fixture.duplicate.'+(++next),version:1,sha256:createHash('sha256').update(source).digest('hex'),access:'read',parameters:parameters.map(field),columns:columns.map(field)};const value:unknown=Reflect.construct(AcceptedDataResource,[grant,source,key,'literature_library']);assert.ok(value instanceof AcceptedDataResource);return value;}
 const captured={input:{candidateId:'candidate',survivorItemId:'survivor',leftItemId:'survivor',rightItemId:'source'}},execution=new Execution(db,merge,captured,'source','applied',false);
 return {db,key,catalog,resources,merge,undo,duplicates,sql,captured,execution};
}
