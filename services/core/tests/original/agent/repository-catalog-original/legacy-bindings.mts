// Original catalog/test_bindings.rs cfg(test) implementation; unique historical fixture helper.
import {CatalogError,type ConversationBinding,type ConversationId} from '@research-assistant/agent-core/conversation';
import {SqliteConversationCatalog,validateBinding,bindingTargetQuery,bindingKind} from '../../../../src/agent/repository/catalog.mts';
/** Test-only Rust impl augmentation. Every other method is inherited from the actual catalog. */
export class OriginalCatalog extends SqliteConversationCatalog {
 async bindLegacyForTests(id:ConversationId,binding:ConversationBinding):Promise<void>{
  if(this.connection.logged())throw new CatalogError('InvalidInput');validateBinding(binding);
  return this.run(async connection=>{try{await connection.exec('BEGIN IMMEDIATE');if(!Boolean((await connection.get('select exists(select 1 from agent_conversations where id = ?1) as present',[id]))?.present))throw new CatalogError('NotFound');if(!Boolean((await connection.get(bindingTargetQuery(binding.kind),[binding.resourceId]))?.present))throw new CatalogError('NotFound');await connection.run('insert into agent_conversation_bindings(conversation_id, resource_kind, resource_id) values (?1, ?2, ?3) on conflict do nothing',[id,bindingKind(binding.kind),binding.resourceId]);await connection.exec('COMMIT');}catch(cause){if(connection.inTransaction){try{await connection.exec('ROLLBACK');}catch{}}throw cause instanceof CatalogError?cause:new CatalogError('Unavailable');}});
 }
}
