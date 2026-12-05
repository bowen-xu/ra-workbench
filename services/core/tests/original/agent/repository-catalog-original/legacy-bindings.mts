import type {AppStore} from '../../../../src/storage/app-store.mts';
// Original catalog/test_bindings.rs cfg(test) implementation; unique historical fixture helper.
import {CatalogError,ConversationDeletionError,validateConversationDeletionRequest,type ConversationBinding,type ConversationId,type ConversationForkRequest,type ConversationFork,type ConversationDeletionRequest,type ConversationDeletionReceipt} from '@research-assistant/agent-core/conversation';
import {SqliteConversationCatalog,validateBinding,bindingTargetQuery,bindingKind} from '../../../../src/agent/repository/catalog.mts';
import {validateForkRequest,replay as replayFork,forkIn} from '../../../../src/agent/repository/catalog/fork.mts';
import {SqlMutationError} from '../../../../src/data-interface/sql-immediate/types.mts';
import {deletionRequestHash,replaySql,domainOr,checkSummary,PreparedDeletion,deleteIn} from '../../../../src/agent/repository/catalog/deletion.mts';
import {workspaces,purgeWorkspaceFiles} from '../../../../src/agent/repository/catalog/deletion/workspace.mts';
import {SnapshotExportError} from '../../../../src/agent/repository/catalog/export.mts';
import {confirmTarget} from '../../../../src/agent/repository/catalog/creation.mts';
import {kindsReading} from '../../../contracts/package-kind-fixture.mts';
/** Test-only Rust impl augmentation. Every other method is inherited from the actual catalog. */
export class OriginalCatalog extends SqliteConversationCatalog {
 // A kind a package provides (plan 5.18, fourth step): composed from a store the catalog takes the store's providers, as the application composes them; over a bare connection the test stand-in answers over the catalog's own reads.
 constructor(connection:ConstructorParameters<typeof SqliteConversationCatalog>[0]){super(connection);this.sessionKinds=()=>kindsReading(operation=>this.run(operation));}
 static override fromAppStore(store:AppStore):OriginalCatalog{const catalog=new OriginalCatalog(store.sharedAgentConnection());catalog.workspaceDirectory=store.agentWorkspaceDirectory();catalog.sessionKinds=()=>store.sessionKinds();return catalog;}
 // Original fork/legacy.rs: SQL-only fixtures retain the actual prepare/publication owners.
 async forkLegacyForTests(request:ConversationForkRequest):Promise<ConversationFork>{
  if(this.connection.logged())throw new CatalogError('InvalidInput');
  validateForkRequest(request);
  const saved=await this.run(db=>replayFork(db,request));if(saved!==null)return saved;
  const prepared=await this.prepareFork(request);
  // A kind a package provides is confirmed by the package before the transaction, as the managed fork confirms it.
  const target=await confirmTarget(this,request.binding);
  return this.run(async db=>db.transaction(async tx=>{
   const saved=await replayFork(tx,request);if(saved!==null)return saved;
   try{await forkIn(tx,prepared,target);}catch(cause){
    if(cause instanceof SqlMutationError&&cause.kind==='Domain')throw cause.original;
    throw new CatalogError('Unavailable');
   }
   const result=await replayFork(tx,request);if(result===null)throw new CatalogError('Corrupt');return result;
  },{mode:'immediate'}));
 }
 // Original deletion/legacy.rs: no production fallback to unmanaged SQL.
 async deleteLegacyForTests(request:ConversationDeletionRequest):Promise<ConversationDeletionReceipt>{
  try{
   if(this.connection.logged())throw new CatalogError('InvalidInput');
   validateConversationDeletionRequest(request);const hash=deletionRequestHash(request);
   const replay=()=>this.run(async db=>{try{return await replaySql(db,request,hash);}catch(cause){const error=domainOr(cause);throw error.cause instanceof CatalogError?error.cause:new CatalogError('Unavailable');}});
   const saved=await replay();if(saved!==null)return saved;
   try{
    checkSummary(await this.read(request.conversation_id,request.binding),request);
    let snapshot;try{snapshot=await this.exportSnapshot(request.conversation_id);}catch(cause){throw new CatalogError(cause instanceof SnapshotExportError?cause.code:'Unavailable');}
    if(snapshot.turns.some(turn=>turn.outcome===null))throw new CatalogError('Busy');
    if(snapshot.watermark!==request.expected_durable_count)throw new CatalogError('Conflict');
   }catch(cause){const saved=await replay();if(saved!==null)return saved;throw cause;}
   return await this.run(async db=>{
    const rows=await workspaces(db,request.conversation_id).catch(cause=>{throw domainOr(cause);});
    if(request.force&&this.workspaceDirectory!==null)await purgeWorkspaceFiles(rows,request,this.workspaceDirectory);
    return db.transaction(async tx=>{
     const saved=await replaySql(tx,request,hash).catch(cause=>{throw domainOr(cause);});if(saved!==null)return saved;
     const prepared=new PreparedDeletion(request,hash,rows,false);
     await deleteIn(tx,prepared).catch(cause=>{throw domainOr(cause);});
     return{request_id:request.request_id,conversation_id:request.conversation_id};
    },{mode:'immediate'});
   });
  }catch(cause){if(cause instanceof ConversationDeletionError)throw cause;throw new ConversationDeletionError(cause instanceof CatalogError?cause:new CatalogError('Unavailable'));}
 }
 async bindLegacyForTests(id:ConversationId,binding:ConversationBinding):Promise<void>{
  if(this.connection.logged())throw new CatalogError('InvalidInput');validateBinding(binding);
  // As the managed creation does: a kind a package provides is confirmed by the package before the transaction.
  const target=await confirmTarget(this,binding);
  return this.run(async connection=>{try{await connection.exec('BEGIN IMMEDIATE');if(!Boolean((await connection.get('select exists(select 1 from agent_conversations where id = ?1) as present',[id]))?.present))throw new CatalogError('NotFound');const query=bindingTargetQuery(binding.kind);if(!(query===undefined?target:Boolean((await connection.get(query,[binding.resourceId]))?.present)))throw new CatalogError('NotFound');await connection.run('insert into agent_conversation_bindings(conversation_id, resource_kind, resource_id) values (?1, ?2, ?3) on conflict do nothing',[id,bindingKind(binding.kind),binding.resourceId]);await connection.exec('COMMIT');}catch(cause){if(connection.inTransaction){try{await connection.exec('ROLLBACK');}catch{}}throw cause instanceof CatalogError?cause:new CatalogError('Unavailable');}});
 }
}
