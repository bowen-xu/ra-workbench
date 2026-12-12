// Original compaction_hook_audit/handlers.rs, c54f796: native identities and status only.
import type { compaction_hooks } from '@research-assistant/agent-core/context';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';

export async function record(db: Connection, auditSeq: bigint, handlers: readonly (readonly [string, compaction_hooks.CompactionHookOutcome | null])[]): Promise<void> {
  const ids = new Set<string>();
  if (handlers.length > 32 || handlers.some(([id]) => {
    const duplicate = isNilUuid(id) || ids.has(id);
    ids.add(id);
    return duplicate;
  })) {
    throw new Error('InvalidQuery');
  }
  const row = await db.get('select notification from agent_compaction_hook_audit where seq=?1', [auditSeq]);
  if (row === undefined)
    throw new Error('QueryReturnedNoRows');
  if (row.notification === 'completed') {
    const expected = await db.get("select count(*) as count from agent_compaction_hook_audit a join agent_compaction_hook_audit s on s.conversation_id=a.conversation_id and s.operation_id=a.operation_id and s.turn_id=a.turn_id and s.stage=a.stage and s.notification='started' join agent_compaction_hook_handlers h on h.audit_seq=s.seq where a.seq=?1", [auditSeq]);
    if (BigInt(expected?.count as bigint) !== BigInt(handlers.length)) {
      throw new Error('InvalidQuery');
    }
  }
  for (const [index, [id, outcome]] of handlers.entries()) {
    await db.run('insert into agent_compaction_hook_handlers(audit_seq,handler_id,display_order,outcome) values(?1,?2,?3,?4)', [auditSeq, id, index, outcome]);
  }
}
