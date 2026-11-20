import {openSql,migrate} from './sql-fixture.mts';
import type {Connection} from '../../../../src/storage/connection.mts';import {randomUUID} from 'node:crypto';
import {insertIn} from '../../../../src/agent/repository/submissions.mts';
import {AgentEvent,type EventPayload} from '@research-assistant/agent-core/protocol';import {appendBatch} from '../../../../src/agent/repository.mts';
import {CatalogError,CatalogMutationError,CatalogDataFailure,type ArchiveConversation} from '@research-assistant/agent-core/conversation';
import {ArchiveFailure,watermark} from '../../../../src/agent/child-archive.mts';
import {ArchiveCommandError} from '../../../../src/agent/catalog-commands.mts';
import {ChildCleanupIntent} from '../../../../src/data-interface/sql-immediate/child-cleanup.mts';
import {uuidV5,rawUuidBytes} from '../../../../src/data-interface/operation-identity.mts';
import type {AppStore} from '../../../../src/storage/index.mts';
import type {SqliteConversationCatalog} from '../../../../src/agent/repository/catalog.mts';
export async function fixture():Promise<readonly[Connection,string,string,string]>{
  const db=await openSql();await migrate(db);const child=randomUUID(),request=randomUUID();
  await db.run("insert into agent_conversations(id,title) values(?,'Child')",[child]);
  const input={remoteCompactionV2:null,userInput:[],skillInstructions:[],instructions:[],instructionConfigs:[],skills:[],text:'Synthetic child',model:{providerId:'fixture',modelId:'test',revision:null},reasoningEffort:null,serviceTier:null,context:[]};
  await db.exec('begin');const record=await insertIn(db,child,request,input);await db.exec('commit');return[db,child,request,record.turn_id];
}
export async function append(db:Connection,child:string,request:string,turn:string,first:bigint,finished:boolean):Promise<void>{
  const payload:EventPayload=finished?{type:'turnFinished',turnId:turn,outcome:'failed'}:
    {type:'turnStarted',turnId:turn,taskKind:'regular',contextSnapshotId:randomUUID(),model:{providerId:'fixture',modelId:'test',revision:null}};
  await appendBatch(db,child,randomUUID(),first-1n,[AgentEvent.new(child,first,0n,request,payload)]);
}
// Original child_archive.rs cfg(all(test,debug_assertions,development-data)) branch.
function previewUnconfirmed(command:ArchiveConversation):CatalogMutationError{return new CatalogMutationError(new CatalogDataFailure('Unknown',{
  operationId:command.operation_id,epoch:null,sqlFence:null,phase:'preview-child-cleanup',sqliteCode:null,sqliteExtendedCode:null,safeCause:'synthetic_preview_cleanup_unconfirmed'}));}
export async function previewArchiveUnconfirmed(store:AppStore,catalog:SqliteConversationCatalog,child:string,request:string):Promise<void>{
  let expected:bigint;try{const db=await store.sharedAgentConnection().lock();try{expected=await watermark(db.raw,child,request);}finally{await db.close();}}
  catch(error){throw new ArchiveFailure(request,null,ArchiveCommandError.from(new CatalogMutationError(error instanceof CatalogError?error:new CatalogError('Unavailable'))));}
  const command:ArchiveConversation={operation_id:uuidV5(child,Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'),rawUuidBytes(request)])),id:child,archived:true,expected_watermark:expected};
  try{await catalog.prepareChildCleanup(new ChildCleanupIntent(request,command),false);}catch(error){throw new ArchiveFailure(request,null,ArchiveCommandError.from(error));}
  throw new ArchiveFailure(request,{operationId:command.operation_id,id:child,archived:true,expectedWatermark:expected},ArchiveCommandError.from(previewUnconfirmed(command)));
}
