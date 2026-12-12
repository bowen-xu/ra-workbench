// Original execution_workspaces/history.rs, c54f796: timestamp/request keyset discovery grants no execution.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E } from '../execution-workspaces.mts';

export interface Entry {
  readonly request_id: string;
  readonly turn_id: string;
  readonly context_snapshot_id: string;
  readonly created_at: string;
  readonly published_proposal_id: string | null;
}

export interface Page {
  readonly entries: readonly Entry[];
  readonly next_cursor: string | null;
}
const cursorSql = "with w as (select conversation_id,request_id,resource_id from agent_execution_workspaces where conversation_id=?1 and resource_id=?2 union select conversation_id,request_id,resource_id from agent_workspace_discards where conversation_id=?1 and resource_id=?2 union select conversation_id,request_id,resource_id from agent_change_sets where conversation_id=?1 and resource_id=?2)\n             select s.created_at from w join agent_submissions s on s.conversation_id=w.conversation_id and s.request_id=w.request_id where w.conversation_id=?1 and w.resource_id=?2 and w.request_id=?3";
const pageSql = "with w as (select conversation_id,request_id,resource_id,turn_id,context_snapshot_id from agent_execution_workspaces where conversation_id=?1 and resource_id=?2 union select conversation_id,request_id,resource_id,turn_id,context_snapshot_id from agent_workspace_discards where conversation_id=?1 and resource_id=?2 union select conversation_id,request_id,resource_id,turn_id,context_snapshot_id from agent_change_sets where conversation_id=?1 and resource_id=?2)\n         select w.request_id,w.turn_id,w.context_snapshot_id,s.created_at,\n           (select p.id from agent_change_sets p where p.conversation_id=w.conversation_id\n            and p.resource_id=w.resource_id and p.request_id=w.request_id\n            and p.turn_id=w.turn_id and p.context_snapshot_id=w.context_snapshot_id\n            and p.status in ('applied','undone') order by p.created_at desc,p.id desc limit 1) as published\n         from w\n         join agent_submissions s on s.conversation_id=w.conversation_id and s.request_id=w.request_id and s.turn_id=w.turn_id and s.context_snapshot_id=w.context_snapshot_id\n         join agent_conversations c on c.id=w.conversation_id\n         where w.conversation_id=?1 and w.resource_id=?2\n         and exists(select 1 from agent_conversation_bindings b where b.conversation_id=c.id and b.resource_kind not in ('note','readingNote') and b.resource_id=w.resource_id)\n         and (?3 is null or s.created_at < ?3 or (s.created_at=?3 and w.request_id < ?4))\n         order by s.created_at desc,w.request_id desc limit ?5";

export async function list(db: Connection, conversation: string, workspaceResource: string, cursor: string | null, limit: number): Promise<Page> {
  if (limit < 1 || limit > 100)
    throw new E('Conflict');
  try {
    let timestamp: string | null = null;
    if (cursor !== null) {
      const row = await db.get(cursorSql, [conversation, workspaceResource, cursor]);
      if (row === undefined)
        throw new E('Conflict');
      timestamp = String(row.created_at);
    }
    const rows = await db.all(pageSql, [conversation, workspaceResource, timestamp, cursor, limit + 1]);
    const id = (value: unknown): string => {
      try {
        const v = stringifyUuid(parseUuid(String(value)));
        if (isNilUuid(v))
          throw new Error();
        return v;
      } catch {
        throw new E('Conflict');
      }
    };
    const entries = rows.map(row => ({
      request_id: id(row.request_id),
      turn_id: id(row.turn_id),
      context_snapshot_id: id(row.context_snapshot_id),
      created_at: String(row.created_at),
      published_proposal_id: row.published === null ? null : id(row.published),
    }));
    const more = entries.length > limit;
    entries.length = Math.min(entries.length, limit);
    return { entries, next_cursor: more ? entries.at(-1)?.request_id ?? null : null };
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}
