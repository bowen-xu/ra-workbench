// Original core/ai/paper_generation_admission.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import {integer, text, type SqlRow} from './sql-values.mts';
export type PaperGenerationSource = (tx: Connection, paper: string, candidate: string) => Promise<string>;
export class PaperConversationAdmission {
  constructor(private readonly transaction: Connection) {}
  async activeRun(taskKind: string, paper: string): Promise<boolean> {const row = await this.transaction.get("select exists(select 1 from ai_runs r join ai_scope_items s on s.run_id=r.id\n         where s.parent_object_id=?1 and r.task_kind=?2\n         and r.status in ('queued','resolving_scope','retrieving','extracting_evidence','generating','validating')) as present", [paper, taskKind]) as SqlRow; return integer(row, 'present') !== 0n;}
  async unarchivedConversation(pointer: string | null): Promise<string | null> {const row = await this.transaction.get('select id from agent_conversations where id=?1 and archived=0', [pointer]) as SqlRow | undefined; return row ? text(row, 'id') : null;}
  async insertConversationAndBinding(candidate: string, paper: string, title: string | null): Promise<void> {if (title !== null) await this.transaction.run('insert into agent_conversations(id,title) values(?1,?2)', [candidate, title]); await this.transaction.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'paper',?2)", [candidate, paper]);}
}
