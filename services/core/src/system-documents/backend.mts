// Original system_documents/backend.rs: exact approval precedes cancellation-gated CAS and replay receipt.
import type {AppStore} from '../storage/index.mts';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {TextBackend,TextSnapshot,TextChange,TargetResult} from '@research-assistant/agent-core/text-patch/backend';
import type {AgentCancellation} from '../agent/cancellation.mts';
import {remember} from '../agent/text-tools/journal.mts';
import {getSubagentBinding} from '../agent/subagents/repository.mts';
import * as subtasks from '../agent/repository/subtasks.mts';
import * as registry from './registry.mts';
import * as storage from './storage.mts';

async function resolveApprovalOrigin(store: AppStore, conversationId: string): Promise<{
  readonly rootConversationId: string;
  readonly sourceSubagentTitle: string | null;
  readonly createdAtMs: number;
}> {
  let rootConversationId = conversationId;
  let sourceSubagentTitle: string | null = null;
  try {
    const db = await store.connection();
    try {
      const seen = new Set<string>([conversationId]);
      let cursor = conversationId;
      for (let hop = 0; hop < 8; hop++) {
        const binding = await getSubagentBinding(db.raw, cursor);
        if (binding !== null) {
          if (sourceSubagentTitle === null) {
            sourceSubagentTitle = binding.title;
          }
          if (seen.has(binding.parentConversationId)) break;
          seen.add(binding.parentConversationId);
          rootConversationId = binding.parentConversationId;
          cursor = binding.parentConversationId;
          continue;
        }
        const subtask = await subtasks.findByChild(db.raw, cursor);
        if (subtask !== null) {
          if (sourceSubagentTitle === null) {
            const conv = await db.raw.get<{readonly title?: string}>(
              'SELECT title FROM agent_conversations WHERE id = ?1',
              [cursor],
            );
            sourceSubagentTitle = typeof conv?.title === 'string' && conv.title.trim() !== '' ? conv.title : null;
          }
          if (seen.has(subtask.parent_conversation_id)) break;
          seen.add(subtask.parent_conversation_id);
          rootConversationId = subtask.parent_conversation_id;
          cursor = subtask.parent_conversation_id;
          continue;
        }
        break;
      }
    } finally {
      await db.close();
    }
  } catch { }
  return {
    rootConversationId,
    sourceSubagentTitle,
    createdAtMs: Date.now(),
  };
}
export class Backend implements TextBackend{
 constructor(readonly store:AppStore,readonly record:SubmissionRecord,readonly cancellation:AgentCancellation){}
 async read(path:string,_saved:boolean,rememberRead:boolean):Promise<TextSnapshot>{const defs=this.store.systemDocuments(),id=registry.idFromPath(path,defs),document=await storage.read(this.store.agentConfigurationDirectory(),id,defs),snapshot={path:document.path,name:document.name,text:document.content,version:document.revision};const db=await this.store.connection();try{if(rememberRead)await remember(db.raw,this.record,snapshot);}finally{await db.close();}return snapshot;}
 async preflight(changes:readonly TextChange[]){const defs=this.store.systemDocuments();if(changes.length!==1)throw new Error('内置文档每次仅修改一个文件');const change=changes[0]!,id=registry.idFromPath(change.path,defs);if(change.destination!==null||change.before===null||change.after===null)throw new Error('内置文档只支持 Update File，不能创建、删除或移动');registry.validate(id,change.after,defs);}
 async commit(requestId:string,changes:readonly TextChange[]):Promise<TargetResult[]>{const defs=this.store.systemDocuments(),replay=await this.query(requestId);if(replay!==null)return replay;await this.preflight(changes);const change=changes[0]!,id=registry.idFromPath(change.path,defs),current=await storage.read(this.store.agentConfigurationDirectory(),id,defs),before=change.before;if(before===null)throw new Error('请先读取目标');if(current.revision!==before.version||current.content!==before.text)throw new Error('文档已变化，请重新读取后修改');await this.store.systemDocumentApprovals().ask(this.record.conversation_id,current,change.after!,this.cancellation,await resolveApprovalOrigin(this.store,this.record.conversation_id));const request=`${this.record.conversation_id}:${requestId}`,saved=await this.cancellation.commitIfActive(()=>storage.commit(this.store.agentConfigurationDirectory(),id,current.revision,change.after!,current.baseline,request,defs));if(!saved.ok)throw new Error('用户已取消本次内置文档写入');return [result(saved.value)];}
 async query(requestId:string){const document=await storage.receipt(this.store.agentConfigurationDirectory(),`${this.record.conversation_id}:${requestId}`,this.store.systemDocuments());return document===null?null:[result(document)];}
}
function result(document:storage.Document):TargetResult{return {path:document.path,name:document.name,status:'applied',message:'修改已保存并立即生效；Diff 仅用于 Undo/Keep 审阅',changeId:null,generation:null};}
